import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshotView } from '../snapshot-view';
import { shopifyPaymentDisplay } from '../order-payment-display';

test('金額超過免運門檻仍顯示來源實收運費，不自行重算', () => {
  for (const fee of ['0.0', '129.00']) {
    const view = snapshotView({ schemaVersion: 1, order: {
      subtotal_price: '2518.5', total_price: fee === '0.0' ? '2518.5' : '2647.5',
      total_shipping_price_set: { shop_money: { amount: fee } },
    } });
    assert.equal(view?.shippingFee, fee);
    assert.equal(view?.subtotal, '2518.5');
  }
});

test('舊快照缺運費不誤顯示為免費', () => {
  assert.equal(snapshotView({ schemaVersion: 1, order: {} })?.shippingFee, '');
});

test('只在 Shopify 與 HQ 付款紀錄一致時顯示運費已付，舊資料缺欄位時需核對', () => {
  const paid = { financialStatus: 'paid', hqPaymentStatus: 'paid', shippingFee: '60.00', active: true, adjusted: false, cod: false };
  assert.equal(shopifyPaymentDisplay(paid), 'shipping-paid');
  assert.equal(shopifyPaymentDisplay({ ...paid, shippingFee: '0.00' }), 'free');
  assert.equal(shopifyPaymentDisplay({ ...paid, shippingFee: '' }), 'paid-unknown-shipping');
  assert.equal(shopifyPaymentDisplay({ ...paid, financialStatus: 'pending' }), 'review');
  assert.equal(shopifyPaymentDisplay({ ...paid, financialStatus: '' }), 'review');
  assert.equal(shopifyPaymentDisplay({ ...paid, financialStatus: 'pending', hqPaymentStatus: 'unpaid' }), 'pending');
  assert.equal(shopifyPaymentDisplay({ ...paid, financialStatus: 'pending', hqPaymentStatus: 'cod', cod: true }), 'cod');
  assert.equal(shopifyPaymentDisplay({ ...paid, adjusted: true }), 'review');
  assert.equal(shopifyPaymentDisplay({ ...paid, active: false }), 'inactive');
});
