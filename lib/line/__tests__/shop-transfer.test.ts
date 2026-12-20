import assert from 'node:assert/strict';
import test from 'node:test';
import { buildLineShopCartMessages, cartForNewItem, lineShopPaymentText } from '../shop-checkout';
import { reportShopTransfer, shopPaymentState } from '../shop-transfer';

const uid = 'synthetic-line-user';
const ref = { orderId: 'order', orderNumber: 'LINE-05', checkoutKey: 'synthetic-key', amount: 364 };
const legacy = {
  source: 'line', externalStore: 'line-chat', externalOrderId: ref.checkoutKey, id: ref.orderId,
  orderNumber: ref.orderNumber, status: 'draft', paymentStatus: 'unpaid', paidAt: null, archivedAt: null,
  deletedAt: null, note: '原收件資料', total: 364, customerId: 'customer', customer: { lineUserId: uid },
  lineShopPayment: null,
};
const payment = { lineUserId: uid, status: 'transfer', amount: 364 };

test('only an owned, current, unpaid LINE order can show transfer instructions or record a report', async () => {
  for (const lineShopPayment of [null, payment]) {
    const order = { ...legacy, lineShopPayment };
    assert.equal(shopPaymentState(order, uid, ref), 'transfer');
    for (const change of [
      { status: 'cancelled' }, { deletedAt: new Date() }, { archivedAt: new Date() },
      { paymentStatus: 'paid' }, { paymentStatus: 'refunded' }, { paidAt: new Date() },
      { total: 333 }, { source: 'manual' }, { externalStore: 'other' },
      { note: '原收件資料\n轉帳末五碼：12345\n顧客已回報，待人工核帳' },
    ]) {
      const changed = { ...order, ...change };
      assert.notEqual(shopPaymentState(changed, uid, ref), 'transfer');
      const noWrites = { get order(): never { throw new Error('unexpected update'); } };
      assert.equal(await reportShopTransfer(noWrites, changed, uid, ref, '00042'), false);
    }
    assert.equal(shopPaymentState(order, 'other', ref), 'unavailable');
  }
});

test('legacy orders require the original checkout key, new transfers can be retrieved by their owner', () => {
  assert.equal(shopPaymentState(null, uid, ref), 'unavailable');
  assert.equal(shopPaymentState(legacy, uid), 'unavailable');
  assert.equal(shopPaymentState(legacy, uid, { ...ref, checkoutKey: 'different' }), 'unavailable');
  assert.equal(shopPaymentState(legacy, uid, { ...ref, orderId: 'other' }), 'unavailable');
  assert.equal(shopPaymentState({ ...legacy, customer: null, customerId: null }, uid, ref), 'transfer');
  assert.equal(shopPaymentState({ ...legacy, lineShopPayment: payment }, uid), 'transfer');
  for (const status of ['ready', 'card_open']) {
    assert.equal(shopPaymentState({ ...legacy, lineShopPayment: { ...payment, status } }, uid), 'card');
  }
});

test('starting another basket preserves the previous reference without its contents or personal data', () => {
  const submitted = { ...ref, recipientName: '測試收件人', items: [
    { productId: 'p', variantId: '1', variantTitle: '小包', price: 304, title: '舊商品', quantity: 1 },
  ] };
  const draft = cartForNewItem(submitted);
  assert.deepEqual({ ...draft }, { items: [], previousTransfer: ref });
  assert.equal(submitted.items.length, 1);
  for (const filled of [false, true]) {
    if (filled) draft.items.push({ ...submitted.items[0], variantId: '2', title: '新商品' });
    const text = JSON.stringify(buildLineShopCartMessages(cartForNewItem(draft)));
    assert.match(text, /查看上筆訂單.*jd=fm_line_orders&number=LINE-05/);
    assert.doesNotMatch(text, /查看付款資訊 LINE-05/);
    assert.doesNotMatch(text, /舊商品|測試收件人|synthetic-key/);
    if (filled) assert.match(text, /shop_cart_qty/);
  }
  const bank = { bankName: '虛構', bankCode: '000', account: 'synthetic', accountLast5: '00000' };
  assert.match(lineShopPaymentText(ref.orderNumber, 364, bank, true), /LINE-05 末五碼/);
});
