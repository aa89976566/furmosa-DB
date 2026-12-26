import targets from '@/config/deployment-targets.json';
import { isPreviewCardRun, isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';
import { RefillError } from '@/lib/refill/errors';

// Match the runtime datasource and the existing reconciliation gate without
// importing the reconciliation module (it already consumes this module).
function phoneDatabase() {
  const value = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_PRISMA_URL?.trim() ||
    process.env.POSTGRES_URL?.trim();
  if (!value) return false;
  try {
    const url = new URL(value);
    const { projectRef, databaseName } = targets.preview.database;
    return ['postgres:', 'postgresql:'].includes(url.protocol) &&
      decodeURIComponent(url.pathname) === '/' + databaseName &&
      (url.hostname === `db.${projectRef}.supabase.co` || (url.hostname.endsWith('.pooler.supabase.com') &&
        decodeURIComponent(url.username) === 'postgres.' + projectRef));
  } catch { return false; }
}

// Only this server-configured rehearsal may retain the two earlier test
// reservations while admitting one fresh phone checkout. No client override.
export function phoneTrial(): { prior: string; lookup: string } | null {
  const env = process.env;
  const ids = /^phone:(c[a-z0-9]{20}8ycn):(c[a-z0-9]{20}n2v0)$/.exec(env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim() ?? '');
  if (!ids || env.APP_ENV !== 'preview' || env.VERCEL_ENV !== 'preview' ||
      env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216' || env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
      env.ECPAY_PREVIEW_TEST_MEMBERS !== 'furmosa-9903' ||
      env.ECPAY_PREVIEW_LIFF_ID !== '2011004252-lFGArUGj' ||
      !Number.isSafeInteger(Number(env.ECPAY_PREVIEW_UNTIL)) ||
      !phoneDatabase() || !isEcpayCheckoutAllowed() || !isEcpayConfigured()) return null;
  return { prior: ids[1], lookup: ids[2] };
}

// Server-only. The pilot can admit a second, explicitly requested simulation
// for exactly one existing paid test order. No URL parameter enables it.
export function priorCardTrialId() {
  const prior = process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim();
  if (!prior || !isPreviewCardRun() || !isEcpayCheckoutAllowed()) return null;
  if (prior.startsWith('phone:')) {
    const trial = phoneTrial();
    if (!trial) throw trialConflict();
    return trial.prior;
  }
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
  if (process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim().startsWith('phone:')) {
    if (phoneTrial()?.prior !== prior) throw trialConflict();
    return trialPrefix + 'phone:' + customerId + ':' + prior;
  }
  return trialPrefix + customerId + ':' + prior;
}
