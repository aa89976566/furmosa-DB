import { isPreviewCardRun, isEcpayCheckoutAllowed } from '@/lib/payments/ecpay/config';
import { RefillError } from '@/lib/refill/errors';

// Server-only. The pilot can admit a second, explicitly requested simulation
// for exactly one existing paid test order. No URL parameter enables it.
export function priorCardTrialId() {
  const prior = process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim();
  if (!prior || !isPreviewCardRun() || !isEcpayCheckoutAllowed()) return null;
  if (!/^[a-zA-Z0-9_-]{1,48}$/.test(prior) || process.env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216') {
    throw trialConflict();
  }
  return prior;
}

export function trialConflict() {
  return new RefillError('這次測試無法另開新單。請保留原訂單，勿重複付款。', 'PREVIEW_ORDER_SCOPE', 409);
}

export const trialPrefix = 'preview:mobile-card:';
export function trialKey(customerId: string, prior: string) {
  return trialPrefix + customerId + ':' + prior;
}
