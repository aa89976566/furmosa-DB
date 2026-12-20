'use client';

import { useEffect, useRef, useState } from 'react';
import { isLineIdTokenUsable } from '@/lib/line/id-token-client';
import { missingRefillPath, reconcileRefillPath } from '@/lib/line/refill-return';

// Start fetching the LIFF SDK as soon as this client module is evaluated.
// Previously the download did not begin until React ran the effect, adding an
// avoidable network round trip before initialization could even start.
const liffModulePromise = import('@line/liff');

export type LiffState = 'loading' | 'slow' | 'ready' | 'error';

const reconnectKey = 'furmosa:liff-reconnect-path';
const pendingKey = 'furmosa:liff-pending-refill';
const orderPath = /^\/liff\/refill\?(?:orderId=[a-zA-Z0-9_-]{1,128}(?:&(?:paid=1|returnType=result))?|returnType=back)$/;

function rememberPath(expectedPath: string, liffId: string, primary: boolean) {
  try {
    window.sessionStorage.removeItem(pendingKey);
    window.sessionStorage.setItem(reconnectKey, expectedPath);
    if (orderPath.test(expectedPath)) {
      window.sessionStorage.setItem(pendingKey, JSON.stringify({ liffId, primary, at: Date.now() }));
    }
  } catch { /* The current URL still works when browser storage is disabled. */ }
}

function clearPath() {
  try {
    window.sessionStorage.removeItem(reconnectKey);
    window.sessionStorage.removeItem(pendingKey);
  } catch { /* No persistent storage available. */ }
}

function takePath(liffId: string, oauth: boolean) {
  try {
    const saved = window.sessionStorage.getItem(reconnectKey);
    const marker = window.sessionStorage.getItem(pendingKey);
    clearPath();
    if (!saved?.startsWith('/liff/')) return null;
    if (!orderPath.test(saved)) return oauth ? saved : null;
    const pending = marker && JSON.parse(marker);
    const age = Date.now() - pending?.at;
    if (pending?.liffId === liffId && age >= 0 && age < 120_000 && (oauth || pending.primary)) return saved;
    return oauth ? missingRefillPath : null;
  } catch { return null; }
}

export function useLiff(liffId: string, reconnectPath?: string, restoreRefillOrder = false) {
  const restoredOrder = useRef<string | null>(null);
  const [state, setState] = useState<LiffState>('loading');
  const [idToken, setIdToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const slowTimer = window.setTimeout(() => {
      if (!cancelled) setState('slow');
    }, 6_000);

    (async () => {
      try {
        const currentUrl = new URL(window.location.href);
        const oauth = currentUrl.searchParams.has('code');
        // LINE's primary and secondary redirects can expose the order at
        // different times. Never allow a bare page to replace a known order.
        restoredOrder.current = null;
        const saved = takePath(liffId, oauth);
        const path = reconnectPath ?? (oauth ? window.location.pathname : window.location.pathname + window.location.search);
        const explicit = restoreRefillOrder ? reconcileRefillPath(path, currentUrl.searchParams) : path;
        const resume = restoreRefillOrder && explicit === '/liff/refill' && saved && orderPath.test(saved) &&
          !currentUrl.searchParams.has('liff.state') && !currentUrl.searchParams.has('view') &&
          !currentUrl.searchParams.has('storeId');
        let expectedPath = resume ? saved : explicit;
        if (restoreRefillOrder && orderPath.test(expectedPath)) restoredOrder.current = expectedPath;

        // Persist before init, which may redirect during external browser login.
        if (expectedPath.startsWith('/liff/') && (!oauth || restoredOrder.current)) {
          rememberPath(expectedPath, liffId, currentUrl.searchParams.has('liff.state'));
        }

        const liff = (await liffModulePromise).default;
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (cancelled) return;
        if (restoreRefillOrder) {
          const after = new URL(window.location.href);
          const resolved = reconcileRefillPath(explicit, after.searchParams);
          expectedPath = resume && resolved === '/liff/refill' ? saved : resolved;
          restoredOrder.current = orderPath.test(expectedPath) ? expectedPath : null;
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
        if (restoredOrder.current && savedPath === path) {
          // The server already rendered this order. A full reload could
          // repeat the SDK's URL cleanup forever.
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

  return { state, idToken, error, retry };
}
