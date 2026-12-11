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
  items: string[];
  delivery: string;
  resumed?: boolean;
}): LineReplyMessage {
  const total = `NT$${input.total.toLocaleString('zh-TW')}`;
  const actionLabel = input.resumed ? '繼續前往綠界付款' : '前往綠界付款';
  const visibleItems = input.items.slice(0, 10);
  return {
    type: 'flex',
    altText: `訂單 ${input.orderNumber}｜應付 ${total}`,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '16px', contents: [
        { type: 'text', text: input.resumed ? '接續原訂單' : '確認訂單', weight: 'bold', size: 'lg', color: '#25231F' },
        { type: 'text', text: `品項｜${visibleItems.join('、')}${input.items.length > visibleItems.length ? ` 等 ${input.items.length} 項` : ''}`, size: 'sm', color: '#25231F', wrap: true },
        { type: 'text', text: `取貨方式｜${input.delivery}`, size: 'sm', color: '#25231F', wrap: true },
        { type: 'text', text: `應付總額 ${total}`, weight: 'bold', size: 'xl', color: '#25231F', wrap: true },
      ] },
      footer: { type: 'box', layout: 'vertical', paddingAll: '16px', paddingTop: '0px', spacing: 'sm', contents: [
        { type: 'box', layout: 'vertical', height: '44px', cornerRadius: '8px',
          justifyContent: 'center', backgroundColor: '#FFD84D',
          action: { type: 'uri', label: actionLabel, uri: input.paymentUrl },
          contents: [{ type: 'text', text: actionLabel, align: 'center', weight: 'bold', color: '#25231F' }],
        },
      ] },
    },
  };
}
