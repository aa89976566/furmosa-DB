import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipmentPaymentSummary } from '../shipment-payment-summary';

const paidLineOrder = {
  status: 'confirmed', paymentStatus: 'paid', shippingFeeType: 'unpaid',
  total: '225', shippingFee: '60',
};

test('待出貨側欄以已收款與訂單運費顯示 LINE 客人無須再付款', () => {
  const view = shipmentPaymentSummary(paidLineOrder, 'pending', false);
  assert.equal(view.title, '已付清，無須再收款');
  assert.equal(view.note, '運費 NT$60 已隨訂單付清。');
  assert.equal(view.shipping, 'NT$60');
  assert.equal(view.total, 'NT$225');
});

test('免運與已另收運費使用各自的明細', () => {
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, shippingFee: '0', shippingFeeType: 'free' }, 'pending', false).shipping, 'NT$0');
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, shippingFee: '0', shippingFeeType: 'prepaid' }, 'pending', false).shipping, '已另收');
});

test('貨到付款金額含已計入訂單的運費，不重複加價', () => {
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, paymentStatus: 'cod', shippingFeeType: 'cod' }, 'pending', false).title, '貨到付款 NT$225');
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, shippingFeeType: 'cod' }, 'pending', false).title, '貨到付款 NT$60');
});

test('待核對、部分付款與退款不顯示為已付清', () => {
  assert.equal(shipmentPaymentSummary(paidLineOrder, 'pending', true).tone, 'review');
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, paymentStatus: 'partial' }, 'pending', false).tone, 'review');
  assert.equal(shipmentPaymentSummary({ ...paidLineOrder, paymentStatus: 'refunded' }, 'pending', false).tone, 'neutral');
});
