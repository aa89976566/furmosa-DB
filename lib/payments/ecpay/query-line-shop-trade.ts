import { generateCheckMacValue, verifyCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig, isEcpayCheckoutAllowed, isLineShopEcpaySandbox } from '@/lib/payments/ecpay/config';

/**
 * TradeStatus=0 may still be awaiting the issuer. Only a signed, matching
 * terminal failure can release the original order for another card attempt.
 */
export async function isLineShopTradeClosedUnpaid(merchantTradeNo: string, amount: number) {
  const sandbox = isLineShopEcpaySandbox();
  if (!sandbox && !isEcpayCheckoutAllowed({ allowPreviewStage: false })) return false;
  const config = getEcpayConfig();
  const url = new URL('/Cashier/QueryTradeInfo/V5', config.paymentUrl);
  if (url.origin !== (sandbox ? 'https://payment-stage.ecpay.com.tw' : 'https://payment.ecpay.com.tw')) return false;
  const request = {
    MerchantID: config.merchantId,
    MerchantTradeNo: merchantTradeNo,
    TimeStamp: String(Math.floor(Date.now() / 1000)),
  };
  const checkMac = generateCheckMacValue(request, config.hashKey, config.hashIV);
  try {
    const response = await fetch(url.href, {
      method: 'POST',
      body: new URLSearchParams({ ...request, CheckMacValue: checkMac }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return false;
    const entries = [...new URLSearchParams(await response.text())];
    const trade = Object.fromEntries(entries);
    return entries.length === Object.keys(trade).length
      && verifyCheckMacValue(trade, config.hashKey, config.hashIV)
      && trade.MerchantID === config.merchantId
      && trade.MerchantTradeNo === merchantTradeNo
      && trade.TradeAmt === String(amount)
      && trade.TradeStatus === '10200095'
      && trade.SimulatePaid !== '1';
  } catch {
    return false;
  }
}
