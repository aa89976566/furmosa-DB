import { generateCheckMacValue, verifyCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig, isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';

// Keep the shop's production-only gate. The existing restricted Preview
// checkout configuration may query only the stage endpoint for refill.
async function queryTrade(
  merchantTradeNo: string,
  amount: number,
  orderId?: string,
): Promise<Record<string, string> | null> {
  const refill = orderId !== undefined;
  if (!isEcpayCheckoutAllowed({ allowPreviewStage: refill }) || !isEcpayConfigured()) return null;
  try {
    const config = getEcpayConfig();
    const url = new URL('/Cashier/QueryTradeInfo/V5', config.paymentUrl);
    const origin = refill && process.env.APP_ENV?.trim() === 'preview'
      ? 'https://payment-stage.ecpay.com.tw'
      : 'https://payment.ecpay.com.tw';
    if (url.origin !== origin || url.username || url.password) return null;
    const request = {
      MerchantID: config.merchantId,
      MerchantTradeNo: merchantTradeNo,
      TimeStamp: String(Math.floor(Date.now() / 1000)),
    };
    const checkMac = generateCheckMacValue(request, config.hashKey, config.hashIV);
    const response = await fetch(url.href, {
      method: 'POST',
      body: new URLSearchParams({ ...request, CheckMacValue: checkMac }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return null;
    const entries = [...new URLSearchParams(await response.text())];
    const trade = Object.fromEntries(entries);
    if (entries.length !== Object.keys(trade).length
      || !verifyCheckMacValue(trade, config.hashKey, config.hashIV)
      || trade.MerchantID !== config.merchantId
      || trade.MerchantTradeNo !== merchantTradeNo
      || trade.TradeAmt !== String(amount)
      || (refill && (!orderId || trade.CustomField1 !== orderId))
      || (trade.SimulatePaid !== undefined && trade.SimulatePaid !== '0')) return null;
    return trade;
  } catch {
    return null;
  }
}

// TradeStatus=0 may still be awaiting the issuer. It never allows a retry.
export async function isLineShopTradeClosedUnpaid(merchantTradeNo: string, amount: number) {
  return (await queryTrade(merchantTradeNo, amount))?.TradeStatus === '10200095';
}

export async function queryVerifiedRefillTrade(input: {
  merchantTradeNo: string;
  amount: number;
  orderId: string;
}) {
  if (!input.orderId) return null;
  return queryTrade(input.merchantTradeNo, input.amount, input.orderId);
}
