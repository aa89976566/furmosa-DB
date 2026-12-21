import { isPreviewCardRun, isEcpayCheckoutAllowed } from '@/lib/payments/ecpay/config';
import { RefillError } from '@/lib/refill/errors';

// Server-only. The pilot can admit a second, explicitly requested simulation
// for exactly one existing paid test order. No URL parameter enables it.
export function priorCardTrialId() {
  const configured = process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim();
  if (!configured || !isPreviewCardRun() || !isEcpayCheckoutAllowed()) return null;
  const prior = lookupTrial() ? configured.slice('lookup:'.length) : configured;
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(prior) || process.env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216') {
    throw trialConflict();
  }
  return prior;
}

export function trialConflict() {
  return new RefillError('這次測試無法另開新單。請保留原訂單，勿重複付款。', 'PREVIEW_ORDER_SCOPE', 409);
}

export const trialPrefix = 'preview:mobile-card:';
// Separate single-use scope for the unpaid background lookup rehearsal.
// Enabling reconciliation alone never changes an existing mobile trial.
export function lookupTrial() {
  const env = process.env;
  return env.VERCEL_ENV === 'preview' && env.APP_ENV === 'preview' &&
    env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216' && env.EXTERNAL_EFFECTS_MODE === 'disabled' &&
    env.ECPAY_PREVIEW_RECONCILE_ENABLED === 'true' &&
    env.ECPAY_PREVIEW_TEST_MEMBERS === 'furmosa-9903' &&
    env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim().startsWith('lookup:') === true;
}
export function mobileTrialKey(customerId: string, prior: string) {
  return trialPrefix + customerId + ':' + prior;
}
export function trialKey(customerId: string, prior: string) {
  return lookupTrial() ? trialPrefix + 'lookup:' + customerId + ':' + prior : mobileTrialKey(customerId, prior);
}
