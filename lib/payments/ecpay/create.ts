import { allowsExternalEffects } from '@/lib/external-effects';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig, isLineShopEcpaySandbox } from '@/lib/payments/ecpay/config';

export type EcpayCheckoutForm = {
  paymentUrl: string;
  fields: Record<string, string>;
};

const EXTERNAL_EFFECTS_DISABLED_ERROR = '外部副作用已停用';

/** Runtime adapter：僅在 choke 讀取兩個政策變數名，傳給純核心。 */
function isEcpayExternalEffectsAllowed(): boolean {
  return allowsExternalEffects({
    APP_ENV: process.env.APP_ENV,
    EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE,
  });
}

/** MerchantTradeNo：綠界最長 20，英數 */
export function buildMerchantTradeNo(prefix = 'RF'): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}${ts}${rand}`.slice(0, 20);
}

function formatTradeDate(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function buildEcpayAioCheckout(input: {
  merchantTradeNo: string;
  amount: number;
  itemName: string;
  tradeDesc?: string;
  clientBackUrl?: string;
  customField1?: string;
  channel?: 'line-shop';
}): EcpayCheckoutForm {
  const lineShop = input.channel === 'line-shop';
  if (!isEcpayExternalEffectsAllowed() && !(lineShop && isLineShopEcpaySandbox())) {
    throw new Error(EXTERNAL_EFFECTS_DISABLED_ERROR);
  }

  const cfg = getEcpayConfig();
  const callbackUrl = lineShop
    ? new URL('/api/payments/ecpay/line-shop/callback', cfg.orderResultUrl).href
    : cfg.orderResultUrl;
  const resultUrl = lineShop
    ? new URL('/api/payments/ecpay/line-shop/return', cfg.returnUrl).href
    : cfg.returnUrl;
  const fields: Record<string, string | number> = {
    MerchantID: cfg.merchantId,
    MerchantTradeNo: input.merchantTradeNo,
    MerchantTradeDate: formatTradeDate(),
    PaymentType: 'aio',
    TotalAmount: input.amount,
    TradeDesc: input.tradeDesc ?? 'FurmosaRefill',
    ItemName: input.itemName.slice(0, 200),
    // ReturnURL is the server-to-server payment truth and must acknowledge 1|OK.
    ReturnURL: callbackUrl,
    // OrderResultURL is posted in the customer's browser and must redirect to LIFF.
    OrderResultURL: resultUrl,
    ClientBackURL: input.clientBackUrl ?? resultUrl,
    ChoosePayment: lineShop ? 'Credit' : 'ALL',
    EncryptType: 1,
    CustomField1: input.customField1 ?? '',
  };

  const stringFields: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === '' || v === undefined || v === null) continue;
    stringFields[k] = String(v);
  }
  stringFields.CheckMacValue = generateCheckMacValue(
    stringFields,
    cfg.hashKey,
    cfg.hashIV,
  );

  return { paymentUrl: cfg.paymentUrl, fields: stringFields };
}
