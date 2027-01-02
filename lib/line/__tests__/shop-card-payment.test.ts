import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLineShopCardPaymentMessage, verifyLineShopCardPaymentNotice, classifyLineShopPaymentReturn } from '@/lib/line/shop-card-payment';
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

test('browser result confirms only a matching receipt and HQ paid, never a manually paid order alone', () => {
  const now=new Date('2027-01-02T00:00:00Z');
  const opened={paymentStatus:'card_open', providerTradeNo:null, paymentPaidAt:null,
    orderPaymentStatus:'unpaid', orderPaidAt:null, orderStatus:'draft', orderTotal:364, paymentAmount:364,
    orderExternalStore:'line-chat', deletedAt:null, archivedAt:null, receivedTradeNo:'DEMO-PROVIDER-TRADE', attemptStatus:'opened'};
  assert.equal(classifyLineShopPaymentReturn('paid',opened),'pending');
  assert.equal(classifyLineShopPaymentReturn('paid',{...opened,orderPaymentStatus:'paid',orderPaidAt:now}),'review');
  assert.equal(classifyLineShopPaymentReturn('paid',{...opened,attemptStatus:'paid'}),'review');
  assert.equal(classifyLineShopPaymentReturn('paid',{...opened,providerTradeNo:'unexpected'}),'review');
  const paid={...opened,paymentStatus:'paid',providerTradeNo:'DEMO-PROVIDER-TRADE',paymentPaidAt:now,
    orderPaymentStatus:'paid',orderPaidAt:now,attemptStatus:'paid'};
  assert.equal(classifyLineShopPaymentReturn('paid',paid),'confirmed');
  // legacy single attempt without the newer attempt record
  assert.equal(classifyLineShopPaymentReturn('paid',{...paid,attemptStatus:null}),'confirmed');
  for(const changed of [{providerTradeNo:'wrong'}, {orderPaymentStatus:'refunded'}, {orderTotal:365},
    {orderStatus:'cancelled'}, {orderExternalStore:'shopify'}, {deletedAt:now}, {archivedAt:now},
    {paymentPaidAt:null}, {orderPaidAt:null}, {attemptStatus:'closed_unpaid'}]) {
    assert.equal(classifyLineShopPaymentReturn('paid',{...paid,...changed}),'review');
  }
  for(const notice of ['invalid_signature','simulation','not_paid','amount_mismatch','unexpected_order','missing_trade_number'] as const) {
    assert.equal(classifyLineShopPaymentReturn(notice,paid),'pending');
  }
});
