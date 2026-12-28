import { memberEntries } from '../../app/liff/register/member-return';
import { isLineIdTokenUsable } from './id-token-client';
import { markEntryClock, startEntryClock, stopEntryClock } from './preview-entry-clock';
import { rememberPath, testRefillId } from './receipt-launch';

// Only the existing points button. Never intercept a payment, OAuth callback,
// store binding, registration continuation or ambiguous/multi-value state.
export function profileEntry(query: URLSearchParams) {
  if (Array.from(query).length !== 1) return null;
  if (query.get('view') === 'profile') return 'profile';
  return /^(?:\/?\?)?view=profile$/.test(query.get('liff.state') ?? '') ? 'primary' : null;
}

export function requestDashboard(idToken: string, signal: AbortSignal, progressive = false) {
  return fetch('/api/line/liff/me', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: progressive ? 'application/x-ndjson' : 'application/json' },
    cache: 'no-store', mode: 'same-origin', redirect: 'error', referrerPolicy: 'origin',
    body: JSON.stringify({ idToken, includeRewards: false }), signal,
  });
}

type ReadSdk = Pick<typeof import('@line/liff').default, 'init' | 'login' | 'logout' | 'isLoggedIn' | 'getIDToken'>;
const path = memberEntries.profile.path;

export function prepareProfile(sdk: ReadSdk) {
  const url = new URL(window.location.href);
  const kind = profileEntry(url.searchParams);
  if (!kind || !/^\/liff\/refill\/?$/.test(url.pathname)) return;
  const primary = kind === 'primary';
  startEntryClock(primary, 'profile');
  rememberPath(path, testRefillId, primary);
  const request = new AbortController();
  if (primary && typeof window.fetch === 'function') {
    // Hide the cold start behind the existing redirect, never wait on it.
    void window.fetch('/api/line/liff/me', { method: 'HEAD', credentials: 'omit', cache: 'no-store',
      mode: 'same-origin', redirect: 'error', referrerPolicy: 'no-referrer', priority: 'low',
      signal: request.signal }).catch(() => {});
  }
  let pending: { token: string; response: Promise<Response> } | undefined;
  let timeout: number | undefined;
  let timedOut = false;
  function discard() {
    pending = undefined;
    request.abort();
    window.clearTimeout(timeout);
  }
  window.addEventListener('pagehide', () => {
    if (!primary && window.__rf1216ProfileClock) stopEntryClock('left');
    discard();
    delete window.__rf1216ProfileBoot;
  }, { once: true });

  const ready = (async () => {
    await sdk.init({ liffId: testRefillId, withLoginOnExternalBrowser: true });
    if (request.signal.aborted) throw Error('navigation');
    if (primary) {
      // LINE owns this redirect. Only continue here if init resolved in place.
      window.location.replace(path);
      return sdk;
    }
    markEntryClock('init');
    const now = new URL(window.location.href);
    const samePage = now.pathname === url.pathname && (!now.search || profileEntry(now.searchParams) === 'profile');
    const token = samePage && sdk.isLoggedIn() && sdk.getIDToken();
    if (token && isLineIdTokenUsable(token)) {
      // Begin the same verified read while React loads. Only one consumer,
      // in this document with the same current identity. No persisted balance.
      markEntryClock('read');
      timeout = window.setTimeout(() => {
        timedOut = true;
        discard();
        if (window.__rf1216ProfileClock) stopEntryClock('read-timeout');
      }, 30_000);
      const response = requestDashboard(token, request.signal, true).then(result => {
        if (!request.signal.aborted) markEntryClock('response');
        return result;
      });
      void response.catch(() => {}); // The hook can attach after a fast rejection.
      pending = { token, response };
    }
    return sdk;
  })();
  void ready.catch(() => {
    if (request.signal.aborted) return;
    if (!primary) stopEntryClock('init-failed');
    const status = document.getElementById('profile-connecting');
    if (status) status.textContent = '暫時無法連接 LINE，請重新開啟會員中心。';
  });
  return {
    path, primary, ready,
    take(idToken: string, signal: AbortSignal) {
      // A late mount must offer a manual retry, never silently begin a second read.
      if (timedOut) return Promise.reject(new Error('會員查詢逾時'));
      const result = pending;
      if (!result) return;
      pending = undefined;
      if (result.token !== idToken || signal.aborted) {
        discard();
        if (window.__rf1216ProfileClock) stopEntryClock('left');
        return;
      }
      // The member hook now owns cancellation and the read deadline.
      window.clearTimeout(timeout);
      signal.addEventListener('abort', discard, { once: true });
      return result.response;
    },
  };
}

declare global {
  interface Window { __rf1216ProfileBoot?: ReturnType<typeof prepareProfile> }
}
