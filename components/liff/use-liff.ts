'use client';

import { useEffect, useState } from 'react';
import { isLineIdTokenUsable } from '@/lib/line/id-token-client';

// Start fetching the LIFF SDK as soon as this client module is evaluated.
// Previously the download did not begin until React ran the effect, adding an
// avoidable network round trip before initialization could even start.
const liffModulePromise = import('@line/liff');

export type LiffState = 'loading' | 'slow' | 'ready' | 'error';

export function useLiff(liffId: string, reconnectPath?: string) {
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
        const reconnectUrl = new URL(
          reconnectPath ?? window.location.pathname + window.location.search,
          window.location.origin,
        ).toString();
        const reconnectKey = 'furmosa:liff-reconnect-path';
        const expectedPath = new URL(reconnectUrl).pathname + new URL(reconnectUrl).search;

        // `withLoginOnExternalBrowser` may redirect from inside `liff.init()`.
        // Persist the intended sub-view before initialization so a shared LIFF
        // endpoint can return to member centre / merchant binding instead of
        // falling back to the default refill screen after OAuth.
        const currentUrl = new URL(window.location.href);
        if (!currentUrl.searchParams.has('code') && expectedPath.startsWith('/liff/')) {
          window.sessionStorage.setItem(reconnectKey, expectedPath);
        }

        const liff = (await liffModulePromise).default;
        await liff.init({ liffId, withLoginOnExternalBrowser: true });
        if (cancelled) return;
        const savedPath = window.sessionStorage.getItem(reconnectKey);

        if (!liff.isLoggedIn()) {
          // LINE can omit query parameters from the OAuth return URL. Keep the
          // original LIFF route locally so store-specific refill QR links survive login.
          window.sessionStorage.setItem(reconnectKey, expectedPath);
          liff.login({ redirectUri: reconnectUrl });
          return;
        }

        if (savedPath?.startsWith('/liff/') && savedPath !== window.location.pathname + window.location.search) {
          window.sessionStorage.removeItem(reconnectKey);
          window.location.replace(new URL(savedPath, window.location.origin).toString());
          return;
        }
        window.sessionStorage.removeItem(reconnectKey);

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

        const message = e instanceof Error ? e.message : 'LIFF 初始化失敗';
        if (/invalid authorization code/i.test(message)) {
          // LINE OAuth codes are single-use. A refresh/back navigation can
          // replay the old code, so discard every OAuth query parameter and
          // restart from the canonical LIFF route.
          const reconnectUrl = new URL(
            reconnectPath ?? window.location.pathname,
            window.location.origin,
          );
          window.location.replace(reconnectUrl.toString());
          return;
        }

        window.clearTimeout(slowTimer);
        setError(message);
        setState('error');
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(slowTimer);
    };
  }, [liffId, reconnectPath]);

  const retry = () => {
    const reconnectUrl = new URL(
      reconnectPath ?? window.location.pathname,
      window.location.origin,
    );
    window.location.replace(reconnectUrl.toString());
  };

  return { state, idToken, error, retry };
}
