'use client';

import { useEffect, useRef, useState } from 'react';
import { isLineIdTokenUsable } from '@/lib/line/id-token-client';
import { markEntryClock, startEntryClock } from '@/lib/line/preview-entry-clock';
import { reconcileRefillPath, refillReturn } from '@/lib/line/refill-return';
import { clearPath, orderPath, receiptAsset, rememberPath, takePath, testRefillId } from '@/lib/line/receipt-launch';

// The server includes the script only for validated, isolated receipt pages.
// Reuse that exact ESM instance, including if its initialization is in flight.
// The regular SDK remains the fallback if the static asset cannot be loaded.
function loadReceiptModule(): Promise<typeof import('./receipt-entry') | null> {
  return import(/* webpackIgnore: true */ receiptAsset).catch(() => null);
}
const earlyModule =
  typeof document !== 'undefined' && document.querySelector('script[data-refill-launch="1"][src="' + receiptAsset + '"]')
    ? loadReceiptModule() : null;
declare global {
  interface Window { __rf1216Boot?: typeof import('./receipt-entry') }
}
const liffModulePromise = typeof window !== 'undefined' && !earlyModule && !window.__rf1216Boot &&
  !window.__rf1216ProfileBoot ? import('@line/liff') : null;

let activeSdk: Pick<typeof import('@line/liff').default, 'isLoggedIn' | 'logout'> | undefined;
export async function sdkForReconnect() {
  return activeSdk ?? (await (liffModulePromise ?? import('@line/liff'))).default;
}

export type LiffState = 'loading' | 'slow' | 'ready' | 'error';

export function useLiff(liffId: string, reconnectPath?: string, restoreRefillOrder: boolean | 'inline' = false) {
  const restoredOrder = useRef<string | null>(null);
  const [state, setState] = useState<LiffState>('loading');
  const [idToken, setIdToken] = useState<string | null>(null);
  const [resumedOrderId, setResumedOrderId] = useState<string>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) setState('slow');
    }, 6_000);

    (async () => {
      try {
        // The script tag can arrive after this chunk on a streamed response.
        // Use the server's receipt flag to join the same module even then.
        const isReceipt = restoreRefillOrder === 'inline' && liffId === testRefillId &&
          reconnectPath?.startsWith('/liff/refill?orderId=');
        const direct = isReceipt && window.__rf1216Boot;
        const early = await (direct || earlyModule || (isReceipt ? loadReceiptModule() : null));
        if (cancelled) return;
        if (direct) delete window.__rf1216Boot;
        const boot = window.__rf1216ProfileBoot;
        const profile = !restoreRefillOrder && liffId === testRefillId && boot && !boot.primary &&
          reconnectPath === boot.path ? boot : null;
        const launch = profile ?? (restoreRefillOrder && liffId === testRefillId ? early?.takeReceiptLaunch() : null);
        const currentUrl = new URL(window.location.href);
        const oauth = currentUrl.searchParams.has('code');
        // LINE's primary and secondary redirects can expose the order at
        // different times. Never allow a bare page to replace a known order.
        restoredOrder.current = null;
        const saved = takePath(liffId, oauth);
        const path = reconnectPath ?? (oauth ? window.location.pathname : window.location.pathname + window.location.search);
        const serverPath = launch
          ? reconcileRefillPath(path, new URLSearchParams(launch.path.split('?')[1])) : path;
        const explicit = restoreRefillOrder ? reconcileRefillPath(serverPath, currentUrl.searchParams) : path;
        const resume = restoreRefillOrder && explicit === '/liff/refill' && saved && orderPath.test(saved) &&
          !currentUrl.searchParams.has('liff.state') && !currentUrl.searchParams.has('view') &&
          !currentUrl.searchParams.has('storeId');
        let expectedPath = resume ? saved : explicit;
        if (restoreRefillOrder && orderPath.test(expectedPath)) restoredOrder.current = expectedPath;

        // Persist before init, which may redirect during external browser login.
        if (expectedPath.startsWith('/liff/') && (!oauth || restoredOrder.current)) {
          rememberPath(expectedPath, liffId, launch?.primary || currentUrl.searchParams.has('liff.state'));
        }

        const liff = launch ? await launch.ready : (await (liffModulePromise ?? import('@line/liff'))).default;
        if (cancelled) return;
        // A bare shell may only learn the order after init. The early launcher
        // owns its own marks, so only instrument the independent Preview fallback.
        const timeFallback = !launch && restoreRefillOrder === 'inline' && liffId === testRefillId;
        if (timeFallback) startEntryClock(!!restoredOrder.current && currentUrl.searchParams.has('liff.state'));
        if (!launch) await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (cancelled) return;
        activeSdk = liff;
        if (restoreRefillOrder) {
          const after = new URL(window.location.href);
          const resolved = reconcileRefillPath(explicit, after.searchParams);
          expectedPath = resume && resolved === '/liff/refill' ? saved : resolved;
          restoredOrder.current = orderPath.test(expectedPath) ? expectedPath : null;
        }
        if (timeFallback) {
          markEntryClock('init');
          if (!restoredOrder.current?.startsWith('/liff/refill?orderId=')) delete window.__rf1216EntryTimes;
        }
        const reconnectUrl = new URL(expectedPath, window.location.origin).toString();

        if (!liff.isLoggedIn()) {
          // LINE can omit query parameters from the OAuth return URL. Keep the
          // original LIFF route locally so store-specific refill QR links survive login.
          rememberPath(expectedPath, liffId, !!restoredOrder.current);
          liff.login({ redirectUri: reconnectUrl });
          return;
        }

        const savedPath = oauth && saved && !orderPath.test(saved) && expectedPath === path && !restoredOrder.current
          ? saved : expectedPath;
        clearPath();
        const currentPath = window.location.pathname + window.location.search;
        // A bare refill shell can accept a validated order revealed by init.
        // A conflict, profile route or store-specific entry must still redirect.
        const inlineId = restoreRefillOrder === 'inline' && path === '/liff/refill' &&
          restoredOrder.current && savedPath === restoredOrder.current
          ? refillReturn(new URLSearchParams(savedPath.split('?')[1])).orderId : null;
        // The SDK may remove the sole view parameter when it finishes in place.
        // Only restore that exact, already verified document without another login.
        if (profile && savedPath === profile.path && /^\/liff\/refill\/?(?:\?view=profile)?$/.test(currentPath) &&
            currentPath !== savedPath) {
          try { window.history.replaceState(window.history.state, '', savedPath); }
          catch { /* The same profile component is already mounted. */ }
        } else if (restoredOrder.current && (savedPath === path || inlineId)) {
          if (savedPath !== currentPath) {
            try { window.history.replaceState(window.history.state, '', savedPath); }
            catch { /* Continue with the validated server route. */ }
          }
        } else if (savedPath.startsWith('/liff/') && (savedPath !== path ||
            (savedPath !== currentPath && (!oauth || !!saved)))) {
          window.location.replace(new URL(savedPath, window.location.origin).toString());
          return;
        }

        const token = liff.getIDToken();
        if (!token || !isLineIdTokenUsable(token)) {
          // LIFF can retain an expired token while still claiming the user is
          // logged in. Clear it and let LINE issue a fresh token instead of
          // sending the stale token to our API and showing a generic 500.
          liff.logout();
          window.location.replace(reconnectUrl);
          return;
        }
        setResumedOrderId(inlineId ?? undefined);
        setIdToken(token);
        window.clearTimeout(slowTimer);
        setState('ready');
      } catch (e) {
        if (cancelled) return;

        const detail = e instanceof Error ? e.message : '';
        if (/invalid authorization code/i.test(detail)) {
          // LINE OAuth codes are single-use. A refresh/back navigation can
          // replay the old code, so discard every OAuth query parameter and
          // restart from the canonical LIFF route.
          const reconnectUrl = new URL(restoredOrder.current ?? reconnectPath ?? window.location.pathname, window.location.origin);
          window.location.replace(reconnectUrl.toString());
          return;
        }

        const message = /abort|timeout|load failed|network|fetch/i.test(detail)
          ? 'LINE 連線中斷，請重新連線。'
          : '暫時無法開啟 LINE，請稍後再試。';
        window.clearTimeout(slowTimer);
        setError(message);
        setState('error');
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
    };
  }, [liffId, reconnectPath, restoreRefillOrder]);

  const retry = () => {
    const reconnectUrl = new URL(restoredOrder.current ?? reconnectPath ?? window.location.pathname, window.location.origin);
    window.location.replace(reconnectUrl.toString());
  };

  return { state, idToken, resumedOrderId, error, retry };
}
