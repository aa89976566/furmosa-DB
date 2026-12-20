import { getPreviewEcpayRelayUrl, isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';

// Configuration diagnostics only. No database or gateway calls. Build logs
// contain fixed labels, never member codes, endpoints, credentials or amounts.
export function previewRefillChecks(): string[] | null {
  const env = process.env;
  if (env.VERCEL_ENV !== 'preview' || env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216' ||
      env.APP_ENV !== 'preview' || env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
      env.ECPAY_PREVIEW_STAGE_ENABLED !== 'true') return null;
  const blocked: string[] = [];
  if (!(Number(env.ECPAY_PREVIEW_UNTIL) > Date.now())) blocked.push('window');
  if (!getPreviewEcpayRelayUrl()) blocked.push('relay');
  if (!(env.ECPAY_PREVIEW_TEST_MEMBERS ?? '').split(',').some(code => /^furmosa-\d+$/.test(code))) {
    blocked.push('members');
  }
  if (!isEcpayConfigured()) blocked.push('gateway');
  if (env.ECPAY_PREVIEW_RECONCILE_ENABLED !== 'true') blocked.push('reconciliation');
  if (!blocked.length && !isEcpayCheckoutAllowed()) blocked.push('checkout');
  return blocked;
}

if (process.argv[1]?.endsWith('/preview-refill-check.ts')) {
  const blocked = previewRefillChecks();
  if (blocked) console.info('[refill-preview] preflight ' + (blocked.length ? 'blocked ' + blocked.join(',') : 'configuration checked'));
}
