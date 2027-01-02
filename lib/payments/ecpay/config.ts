import { allowsExternalEffects } from '@/lib/external-effects';

function readEnv(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v || undefined;
}

export function getEcpayConfig(): {
  merchantId: string;
  hashKey: string;
  hashIV: string;
  paymentUrl: string;
  returnUrl: string;
  orderResultUrl: string;
} {
  const merchantId = readEnv('ECPAY_MERCHANT_ID');
  const hashKey = readEnv('ECPAY_HASH_KEY');
  const hashIV = readEnv('ECPAY_HASH_IV');
  if (!merchantId || !hashKey || !hashIV) {
    throw new Error('缺少綠界環境變數 ECPAY_MERCHANT_ID / ECPAY_HASH_KEY / ECPAY_HASH_IV');
  }

  const appUrl = (readEnv('NEXT_PUBLIC_APP_URL') ?? '').replace(/\/$/, '');
  const paymentUrl =
    readEnv('ECPAY_PAYMENT_URL') ??
    STAGE_CHECKOUT_URL;
  const returnUrl =
    readEnv('ECPAY_RETURN_URL') ?? `${appUrl}/api/payments/ecpay/return`;
  const orderResultUrl =
    readEnv('ECPAY_ORDER_RESULT_URL') ??
    `${appUrl}/api/payments/ecpay/callback`;

  if (!appUrl && (!readEnv('ECPAY_RETURN_URL') || !readEnv('ECPAY_ORDER_RESULT_URL'))) {
    throw new Error('請設定 NEXT_PUBLIC_APP_URL 或完整的 ECPAY_RETURN_URL／ECPAY_ORDER_RESULT_URL');
  }

  return { merchantId, hashKey, hashIV, paymentUrl, returnUrl, orderResultUrl };
}

export function isEcpayConfigured(): boolean {
  return Boolean(
    readEnv('ECPAY_MERCHANT_ID') &&
      readEnv('ECPAY_HASH_KEY') &&
      readEnv('ECPAY_HASH_IV'),
  );
}

const STAGE_CHECKOUT_URL = 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5';

export function getPreviewEcpayRelayUrl(): string | null {
  if (readEnv('APP_ENV') !== 'preview' || readEnv('VERCEL_ENV') !== 'preview') return null;
  const relayUrl = readEnv('ECPAY_PREVIEW_STAGE_RELAY_URL');
  return relayUrl && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/[a-f0-9]{48}$/.test(relayUrl)
    ? relayUrl
    : null;
}

export function isEcpayCheckoutAllowed({ allowPreviewStage = true } = {}): boolean {
  if (isLineShopEcpaySandboxRequested()) return false;
  const appEnv = readEnv('APP_ENV');
  const deploymentEnv = readEnv('VERCEL_ENV');
  if (appEnv === 'preview' && deploymentEnv === 'preview') {
    if (!allowPreviewStage) return false;
    const branchHost = readEnv('VERCEL_BRANCH_URL');
    if (!branchHost || !/^[a-z0-9-]+\.vercel\.app$/.test(branchHost)) return false;
    const origin = `https://${branchHost}`;
    return (
      readEnv('ECPAY_PREVIEW_STAGE_ENABLED') === 'true' &&
      getPreviewEcpayRelayUrl() !== null &&
      readEnv('ECPAY_MERCHANT_ID') === '3002607' &&
      readEnv('ECPAY_PAYMENT_URL') === STAGE_CHECKOUT_URL &&
      readEnv('ECPAY_RETURN_URL') === `${origin}/api/payments/ecpay/return` &&
      readEnv('ECPAY_ORDER_RESULT_URL') === `${origin}/api/payments/ecpay/callback`
    );
  }
  if (deploymentEnv === 'preview') return false;
  return allowsExternalEffects({ APP_ENV: appEnv, EXTERNAL_EFFECTS_MODE: readEnv('EXTERNAL_EFFECTS_MODE') });
}

/** Never fall through to a live checkout if a QA service is misconfigured. */
export function isLineShopEcpaySandboxRequested(): boolean {
  return process.env.LINE_SHOP_ECPAY_SANDBOX === 'true' ||
    process.env.RAILWAY_PROJECT_NAME === 'furmosa-line-payment-staging' ||
    process.env.RAILWAY_SERVICE_NAME === 'furmosa-hq-payment-qa' ||
    process.env.RAILWAY_PUBLIC_DOMAIN === 'furmosa-hq-payment-qa-staging.up.railway.app';
}

/** Narrow exception for the existing dedicated LINE payment QA service only.
 * All other external effects remain disabled. No fallback to a live provider. */
export function isLineShopEcpaySandbox(): boolean {
  const domain = 'furmosa-hq-payment-qa-staging.up.railway.app';
  if (
    process.env.APP_ENV !== 'test' ||
    process.env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
    process.env.LINE_SHOP_ECPAY_SANDBOX !== 'true' ||
    process.env.RAILWAY_PROJECT_NAME !== 'furmosa-line-payment-staging' ||
    process.env.RAILWAY_ENVIRONMENT_NAME !== 'staging' ||
    process.env.RAILWAY_SERVICE_NAME !== 'furmosa-hq-payment-qa' ||
    process.env.RAILWAY_PUBLIC_DOMAIN !== domain ||
    process.env.VERCEL_ENV ||
    process.env.ECPAY_PAYMENT_URL !== STAGE_CHECKOUT_URL ||
    process.env.ECPAY_MERCHANT_ID !== '3002607'
  ) return false;

  try {
    const origin = 'https://' + domain;
    if (new URL(process.env.NEXT_PUBLIC_APP_URL ?? '').href !== origin + '/') return false;
    const databases = [process.env.DATABASE_URL, process.env.DIRECT_URL].map(value => new URL(value ?? ''));
    if (!databases.every(url => url.protocol === 'postgresql:' &&
        url.hostname === 'postgres.railway.internal' && (!url.port || url.port === '5432') &&
        /^\/[A-Za-z0-9_-]+$/.test(url.pathname) && !url.hash &&
        [...url.searchParams].every(([key, value]) => key === 'schema' && value === 'public')) ||
        databases[0].pathname !== databases[1].pathname) return false;
    const config = getEcpayConfig();
    return config.returnUrl === origin + '/api/payments/ecpay/return' &&
      config.orderResultUrl === origin + '/api/payments/ecpay/callback';
  } catch {
    return false;
  }
}

/** Stage records must belong to a fixture, not a copied/ordinary order. */
export function isLineShopSandboxOrder(order: { orderNumber: string; externalStore: string | null }, lineUserId: string): boolean {
  const recipient = process.env.LINE_SANDBOX_TEST_RECIPIENT_ID?.trim();
  return isLineShopEcpaySandbox() && order.externalStore === 'line-chat' &&
    /^LINE-SANDBOX-[0-9A-F]{8}$/.test(order.orderNumber) &&
    !!recipient && /^U[a-f0-9]{32}$/i.test(recipient) && lineUserId === recipient;
}
