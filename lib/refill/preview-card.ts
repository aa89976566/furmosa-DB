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

// Only this server-configured rehearsal may retain the three earlier test
// reservations while admitting one fresh phone checkout. No client override.
// A separate admin-only phase expires without ever turning on payment.
function preparing() {
  const env = process.env;
  return env.VERCEL_BRANCH_URL === 'furmosa-db-git-codex-rf1216-aa89976566s-projects.vercel.app' &&
    env.ECPAY_PREVIEW_STAGE_ENABLED === 'false' && env.ECPAY_PREVIEW_UNTIL === '0' &&
    env.ECPAY_MERCHANT_ID === '3002607' && env.LINE_LOGIN_CHANNEL_ID === '2011004252' &&
    env.LINE_LIFF_ID_REFILL === '2011004252-lFGArUGj' &&
    env.ECPAY_PAYMENT_URL === 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5' &&
    Date.now() >= 1798406140081 && Date.now() < 1798407940081;
}

export function phoneTrial(): { prior: string; lookup: string; base: string } | null {
  const env = process.env;
  const draftOnly = preparing();
  const scope = draftOnly ? 'phone:cmxqpwt4h00026r98tcra8ycn:cmxwiszxr0002ca9l6xsvn2v0:cmy50rpji0002t6vu2kl1y69k' : env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim();
  const ids = /^phone:(c[a-z0-9]{20}8ycn):(c[a-z0-9]{20}n2v0):(c[a-z0-9]{20}y69k)$/.exec(scope ?? '');
  if (!ids || env.APP_ENV !== 'preview' || env.VERCEL_ENV !== 'preview' ||
      env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216' || env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
      (!draftOnly && env.ECPAY_PREVIEW_TEST_MEMBERS !== 'furmosa-9903') ||
      env.ECPAY_PREVIEW_LIFF_ID !== '2011004252-lFGArUGj' ||
      !Number.isSafeInteger(Number(env.ECPAY_PREVIEW_UNTIL)) ||
      !phoneDatabase() || (!draftOnly && !isEcpayCheckoutAllowed()) || !isEcpayConfigured()) return null;
  return { base: ids[1], lookup: ids[2], prior: ids[3] };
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

export const retiredDraft = 'cmy5x5cd60002l8njbz6b5gdk';
export const trialPrefix = 'preview:mobile-card:';
export function trialKey(customerId: string, prior: string) {
  if (preparing() || process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID?.trim().startsWith('phone:')) {
    if (phoneTrial()?.prior !== prior) throw trialConflict();
    return trialPrefix + 'phone:1228:' + customerId + ':' + prior;
  }
  return trialPrefix + customerId + ':' + prior;
}
