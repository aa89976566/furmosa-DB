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

export function isPreviewCardRun(): boolean {
  return readEnv('VERCEL_ENV') === 'preview' && Boolean(readEnv('ECPAY_PREVIEW_LIFF_ID'));
}

export function previewCardMemberAllowed(code: string): boolean {
  return isPreviewCardRun() && isEcpayCheckoutAllowed() && Boolean(code) &&
    (readEnv('ECPAY_PREVIEW_TEST_MEMBERS') ?? '').split(',').includes(code);
}

export function getPreviewEcpayRelayUrl(): string | null {
  if (readEnv('APP_ENV') !== 'preview' || readEnv('VERCEL_ENV') !== 'preview') return null;
  const relayUrl = readEnv('ECPAY_PREVIEW_STAGE_RELAY_URL');
  if (readEnv('ECPAY_PREVIEW_LIFF_ID') === '2011004252-lFGArUGj' && relayUrl &&
      /^https:\/\/furmosa-payment-stage-check-dpmvs3ote-aa89976566s-projects\.vercel\.app\/[a-f0-9]{48}$/.test(relayUrl)) return relayUrl;
  return relayUrl && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/[a-f0-9]{48}$/.test(relayUrl)
    ? relayUrl
    : null;
}

export function isEcpayCheckoutAllowed({ allowPreviewStage = true } = {}): boolean {
  const appEnv = readEnv('APP_ENV');
  const deploymentEnv = readEnv('VERCEL_ENV');
  if (appEnv === 'preview' && deploymentEnv === 'preview') {
    if (!allowPreviewStage) return false;
    const branchHost = readEnv('VERCEL_BRANCH_URL');
    if (!branchHost || !/^[a-z0-9-]+\.vercel\.app$/.test(branchHost)) return false;
    const origin = `https://${branchHost}`;
    return (
      readEnv('ECPAY_PREVIEW_STAGE_ENABLED') === 'true' &&
      (!readEnv('ECPAY_PREVIEW_LIFF_ID') || (
        readEnv('ECPAY_PREVIEW_LIFF_ID') === '2011004252-lFGArUGj' &&
        readEnv('LINE_LIFF_ID_REFILL') === readEnv('ECPAY_PREVIEW_LIFF_ID') &&
        readEnv('LINE_LOGIN_CHANNEL_ID') === '2011004252' &&
        Number(readEnv('ECPAY_PREVIEW_UNTIL')) > Date.now()
      )) &&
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
