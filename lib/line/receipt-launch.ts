import { markEntryClock, startEntryClock } from './preview-entry-clock';
import { missingRefillPath, reconcileRefillPath, refillReturn } from './refill-return';

export const testRefillId = '2011004252-lFGArUGj';
export const receiptAsset = '/liff/receipt-rf1216-v5.js';

// If the SDK finishes in the first document, retain the light receipt
// selector only for the same order. No login or payment fields are copied.
export function primaryReceiptTarget(path: string, query: URLSearchParams, build?: string) {
  const target = reconcileRefillPath(path, query);
  if (!build || !/^[a-f0-9]{8}$/.test(build) || target !== path ||
      !/^\/liff\/refill\?orderId=[a-zA-Z0-9_-]{1,128}$/.test(path) ||
      refillReturn(query).path !== path) return target;
  return target + '&previewRun=' + build;
}

// Keep redirects, OAuth, payment returns and all ambiguous parameters on
// the standard launcher. A test tag is never used for authorization.
export function directReceipt(query: URLSearchParams) {
  return Array.from(query).length === 2 && /^[a-zA-Z0-9_-]{1,128}$/.test(query.get('orderId') ?? '') &&
    /^[a-f0-9]{8}$/.test(query.get('previewRun') ?? '');
}

export function previewOrdersIntent(action: string | null) {
  return (action === 'fm_orders' || action === 'fm_refill_orders') &&
    receiptEntryEnabled(process.env, process.env.LINE_LIFF_ID_REFILL?.trim() ?? '');
}

export function receiptEntryEnabled(env: Readonly<Record<string, string | undefined>>, liffId: string) {
  return env.VERCEL_ENV === 'preview' && env.APP_ENV === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216' && liffId === testRefillId;
}

const reconnectKey = 'furmosa:liff-reconnect-path';
const pendingKey = 'furmosa:liff-pending-refill';
export const orderPath = /^\/liff\/refill\?(?:orderId=[a-zA-Z0-9_-]{1,128}(?:&(?:paid=1|returnType=result))?|returnType=back)$/;

export function rememberPath(expectedPath: string, liffId: string, primary: boolean) {
  try {
    window.sessionStorage.removeItem(pendingKey);
    window.sessionStorage.setItem(reconnectKey, expectedPath);
    if (orderPath.test(expectedPath)) {
      window.sessionStorage.setItem(pendingKey, JSON.stringify({ liffId, primary, at: Date.now() }));
    }
  } catch { /* The current URL still works when browser storage is disabled. */ }
}

export function clearPath() {
  try {
    window.sessionStorage.removeItem(reconnectKey);
    window.sessionStorage.removeItem(pendingKey);
  } catch { /* No persistent storage available. */ }
}

export function takePath(liffId: string, oauth: boolean) {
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

// The SDK owns the primary → secondary navigation. Save only the validated
// route before starting init. The hook remains the sole consumer of identity.
export function prepareReceipt<T extends { init: (options: { liffId: string; withLoginOnExternalBrowser: boolean }) => Promise<unknown> }>(sdk: T) {
  const url = new URL(window.location.href);
  if (url.pathname !== '/liff/refill' && url.pathname !== '/liff/refill/') return null;
  const { orderId, path } = refillReturn(url.searchParams);
  if (!orderId || !path) return null;
  const primary = url.searchParams.has('liff.state');
  startEntryClock(primary);
  rememberPath(path, testRefillId, primary);
  const ready = (async () => {
    await sdk.init({ liffId: testRefillId, withLoginOnExternalBrowser: true });
    // A standalone primary page replaces itself even if init resolves
    // in place. Leave its start marker for the final receipt document.
    if (!primary || !window.document?.querySelector('script[data-refill-primary]')) markEntryClock('init');
    return sdk;
  })();
  // The hook can attach after a fast rejection. Retain the original promise
  // so errors reach the existing reconnect flow without a second init.
  void ready.catch(() => {});
  return { path, primary, ready };
}
