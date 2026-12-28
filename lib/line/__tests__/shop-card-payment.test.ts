import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLineShopCardPaymentMessage, verifyLineShopCardPaymentNotice } from '@/lib/line/shop-card-payment';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';

const expected = {
  merchantId: '0000000000',
  merchantTradeNo: 'LINEDEMO123',
  amount: 364,
  hashKey: 'synthetic-hash-key',
  hashIV: 'synthetic-hash-iv',
};

function paymentNotice(overrides: Record<string, string> = {}) {
  const values = {
    MerchantID: expected.merchantId,
    MerchantTradeNo: expected.merchantTradeNo,
    TradeAmt: String(expected.amount),
    SimulatePaid: '0',
    RtnCode: '1',
    TradeNo: 'DEMO-PROVIDER-TRADE',
    ...overrides,
  };
  return { ...values, CheckMacValue: generateCheckMacValue(values, expected.hashKey, expected.hashIV) };
}

test('LINE payment accepts only a signed success for the expected merchant, order and amount', () => {
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice(), expected), 'paid');
  assert.equal(verifyLineShopCardPaymentNotice({ ...paymentNotice(), TradeAmt: '1' }, expected), 'invalid_signature');
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ TradeAmt: '363' }), expected), 'amount_mismatch');
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ MerchantID: '1111111111' }), expected), 'unexpected_order');
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ MerchantTradeNo: 'OTHER' }), expected), 'unexpected_order');
});

test('simulated, failed and unidentified transactions do not mark a LINE order as paid', () => {
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ SimulatePaid: '1' }), expected), 'simulation');
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ RtnCode: '0' }), expected), 'not_paid');
  assert.equal(verifyLineShopCardPaymentNotice(paymentNotice({ TradeNo: '' }), expected), 'missing_trade_number');
});

test('LINE confirmation shows what will be collected and one payment action', () => {
  const raw = JSON.stringify(buildLineShopCardPaymentMessage({
    orderNumber: 'LINE-DEMO-1',
    total: 364,
    paymentUrl: 'https://example.test/line/payment',
    items: ['棒棒牛 ×2', '雞霸 ×1'],
    delivery: '7-ELEVEN 取貨 名湖門市',
  }));
  assert.match(raw, /LINE-DEMO-1/);
  assert.match(raw, /NT\$364/);
  assert.match(raw, /棒棒牛 ×2、雞霸 ×1/);
  assert.match(raw, /7-ELEVEN 取貨 名湖門市/);
  assert.match(raw, /前往綠界付款/);
  assert.equal((raw.match(/"type":"uri"/g) ?? []).length, 1);
  assert.doesNotMatch(raw, /銀行轉帳|Apple Pay/);
});
