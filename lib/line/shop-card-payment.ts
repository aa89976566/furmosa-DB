import type { LineReplyMessage } from '@/lib/line/reply';
import { verifyCheckMacValue } from '@/lib/payments/ecpay/check-mac';

type ExpectedCardPayment = {
  merchantId: string;
  merchantTradeNo: string;
  amount: number;
  hashKey: string;
  hashIV: string;
};

export function verifyLineShopCardPaymentNotice(params: Record<string, string>, expected: ExpectedCardPayment) {
  if (!verifyCheckMacValue(params, expected.hashKey, expected.hashIV)) return 'invalid_signature';
  if (params.MerchantID !== expected.merchantId || params.MerchantTradeNo !== expected.merchantTradeNo) {
    return 'unexpected_order';
  }
  if (params.SimulatePaid !== '0') return 'simulation';
  if (params.RtnCode !== '1') return 'not_paid';
  if (!/^\d+$/.test(params.TradeAmt ?? '') || !Number.isSafeInteger(expected.amount) ||
      expected.amount < 1 || Number(params.TradeAmt) !== expected.amount) return 'amount_mismatch';
  if (!params.TradeNo?.trim()) return 'missing_trade_number';
  return 'paid';
}

export function buildLineShopCardPaymentMessage(input: {
  orderNumber: string;
  total: number;
  paymentUrl: string;
  paymentId?: string;
}): LineReplyMessage {
  const total = `NT$${input.total.toLocaleString('zh-TW')}`;
  return {
    type: 'flex',
    altText: `訂單 ${input.orderNumber}｜應付 ${total}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '16px', contents: [
        { type: 'text', text: '訂單已建立', weight: 'bold', size: 'lg', color: '#25231F' },
        { type: 'text', text: `訂單 ${input.orderNumber}`, size: 'sm', color: '#25231F', wrap: true },
        { type: 'text', text: `應付 ${total}`, weight: 'bold', size: 'xl', color: '#25231F', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', paddingAll: '16px', paddingTop: '0px', spacing: 'sm', contents: [
        { type: 'box', layout: 'vertical', height: '44px', cornerRadius: '8px',
          justifyContent: 'center', backgroundColor: '#FFD84D',
          action: { type: 'uri', label: '信用卡／Apple Pay', uri: input.paymentUrl },
          contents: [{ type: 'text', text: '信用卡／Apple Pay', align: 'center', weight: 'bold', color: '#25231F' }],
        },
        ...(input.paymentId ? [{ type: 'button', style: 'link', height: 'sm', action: {
          type: 'postback', label: '銀行轉帳', data: `jd=shop_pay_transfer&id=${encodeURIComponent(input.paymentId)}`, displayText: '銀行轉帳',
        } }] : []),
      ] },
    },
  };
}
