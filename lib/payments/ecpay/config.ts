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
    'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5';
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

const ECPAY_STAGE_CHECKOUT = 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5';

/** Permit only LINE Shop checkout in our isolated Railway payment test environment. */
export function isLineShopEcpaySandbox(): boolean {
  if (
    process.env.APP_ENV !== 'test' ||
    process.env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
    process.env.LINE_SHOP_ECPAY_SANDBOX !== 'true' ||
    process.env.RAILWAY_PROJECT_NAME !== 'furmosa-line-payment-staging' ||
    process.env.RAILWAY_ENVIRONMENT_NAME !== 'staging' ||
    process.env.ECPAY_PAYMENT_URL !== ECPAY_STAGE_CHECKOUT ||
    process.env.ECPAY_MERCHANT_ID !== '3002607'
  ) return false;

  try {
    const domain = process.env.RAILWAY_PUBLIC_DOMAIN;
    if (!domain || !/^[a-z0-9-]+\.up\.railway\.app$/.test(domain)) return false;
    const origin = 'https://' + domain;
    if (new URL(process.env.NEXT_PUBLIC_APP_URL ?? '').href !== origin + '/') return false;

    const databaseUrls = [process.env.DATABASE_URL, process.env.DIRECT_URL ?? process.env.DATABASE_URL];
    const isolatedDatabase = databaseUrls.every(value => {
      const url = new URL(value ?? '');
      return url.protocol === 'postgresql:' && url.hostname === 'postgres.railway.internal';
    });
    if (!isolatedDatabase) return false;

    const config = getEcpayConfig();
    return new URL(config.returnUrl).origin === origin && new URL(config.orderResultUrl).origin === origin;
  } catch {
    return false;
  }
}
