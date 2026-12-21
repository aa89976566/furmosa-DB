import { createHmac } from 'node:crypto';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig, getPreviewEcpayRelayUrl, isEcpayCheckoutAllowed } from '@/lib/payments/ecpay/config';

export type EcpayCheckoutForm = {
  paymentUrl: string;
  fields: Record<string, string>;
};

const EXTERNAL_EFFECTS_DISABLED_ERROR = '外部副作用已停用';


/** MerchantTradeNo：綠界最長 20，英數 */
export function buildMerchantTradeNo(prefix = 'RF'): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}${ts}${rand}`.slice(0, 20);
}

const tradeDateFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei',
  dateStyle: 'short',
  timeStyle: 'medium',
  hourCycle: 'h23',
});

function formatTradeDate(date = new Date()): string {
  return tradeDateFormatter.format(date).replaceAll('-', '/');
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
  // Fail-closed：讀取 merchant config／產生 CheckMac／form／付款 URL 之前先拒絕。
  const lineShop = input.channel === 'line-shop';
  if (!isEcpayCheckoutAllowed({ allowPreviewStage: !lineShop })) {
    throw new Error(EXTERNAL_EFFECTS_DISABLED_ERROR);
  }

  const cfg = getEcpayConfig();
  const callbackUrl = lineShop
    ? new URL('/api/payments/ecpay/line-shop/callback', cfg.orderResultUrl).href
    : cfg.orderResultUrl;
  const resultUrl = lineShop
    ? new URL('/api/payments/ecpay/line-shop/return', cfg.returnUrl).href
    : cfg.returnUrl;
  const clientBackUrl = new URL(input.clientBackUrl ?? resultUrl);
  if (!lineShop && !input.clientBackUrl && input.customField1) {
    clientBackUrl.searchParams.set('orderId', input.customField1);
  }
  const relay = lineShop ? null : getPreviewEcpayRelayUrl();
  const previewCard = Boolean(relay && process.env.ECPAY_PREVIEW_LIFF_ID);
  let notification = relay ?? callbackUrl;
  let browserResult = resultUrl;
  if (relay && process.env.ECPAY_PREVIEW_LIFF_ID) {
    // Bind both Preview-only relay routes to this trade. Never forward a
    // Vercel credential (or the relay signing key) to the browser or ECPay.
    const dest = new URL(relay);
    const orderId = input.customField1 ?? '';
    if (input.amount !== 129 || !/^RF[A-Z0-9]{6,18}$/.test(input.merchantTradeNo) ||
        !/^[a-zA-Z0-9_-]{1,48}$/.test(orderId) || input.clientBackUrl) {
      throw new Error('測試範圍僅限新建首罐訂單。');
    }
    const pair = input.merchantTradeNo + '/' + orderId;
    const tag = createHmac('sha256', dest.pathname.slice(1)).update(pair).digest('hex').slice(0, 40);
    if (dest.hostname === 'furmosa-payment-stage-check-66gx393i2-aa89976566s-projects.vercel.app') {
      const base = dest.origin + '/api/relay?k=' + tag + '&t=' + input.merchantTradeNo + '&o=' + orderId + '&m=';
      notification = base + 'callback';
      browserResult = base + 'return';
      clientBackUrl.href = base + 'back';
    } else {
      const root = dest.origin + '/' + tag + '/' + pair;
      notification = root + '/callback';
      browserResult = root + '/return';
      clientBackUrl.href = root + '/back?orderId=' + orderId;
    }
  }
  const fields: Record<string, string | number> = {
    MerchantID: cfg.merchantId,
    MerchantTradeNo: input.merchantTradeNo,
    MerchantTradeDate: formatTradeDate(),
    PaymentType: 'aio',
    TotalAmount: input.amount,
    TradeDesc: input.tradeDesc ?? 'FurmosaRefill',
    ItemName: input.itemName.slice(0, 200),
    // ReturnURL is the server-to-server payment truth and must acknowledge 1|OK.
    ReturnURL: notification,
    // OrderResultURL is posted in the customer's browser and must redirect to LIFF.
    OrderResultURL: browserResult,
    ClientBackURL: clientBackUrl.href,
    ChoosePayment: lineShop || previewCard ? 'Credit' : 'ALL',
    // Only the isolated, opt-in trial uses the ordinary one-time card form.
    ...(previewCard ? { UnionPay: 2 } : {}),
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
