import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyJarExchangeConsignmentPricing,
  isJarExchangeConsignmentDelivery,
  isJarExchangeProductLine,
  shouldCreateJarExchangeSale,
} from '@/lib/jar-exchange/revenue';

test('isJarExchangeProductLine uses productCategory only', () => {
  assert.equal(
    isJarExchangeProductLine({ productCategory: 'JAR_EXCHANGE', productName: '牛肉凍乾' }),
    true,
  );
  assert.equal(
    isJarExchangeProductLine({ productCategory: 'STANDARD', productName: '換罐-牛肉凍乾' }),
    false,
  );
  assert.equal(isJarExchangeProductLine({ productName: '換罐-牛肉凍乾' }), false);
});

test('paid refill preorder serial redemption never creates a second sales order', () => {
  assert.equal(shouldCreateJarExchangeSale({ linkedRefillOrderId: 'refill_paid_1' }), false);
  assert.equal(shouldCreateJarExchangeSale({ linkedRefillOrderId: null }), true);
});

test('isJarExchangeConsignmentDelivery', () => {
  assert.equal(
    isJarExchangeConsignmentDelivery({
      orderType: 'merchant',
      merchantId: 'm1',
      customerId: null,
      items: [{ productCategory: 'JAR_EXCHANGE', productName: '換罐-牛肉凍乾' }],
    }),
    true,
  );
  assert.equal(
    isJarExchangeConsignmentDelivery({
      orderType: 'merchant',
      merchantId: 'm1',
      customerId: 'c1',
      items: [{ productCategory: 'JAR_EXCHANGE', productName: '換罐-牛肉凍乾' }],
    }),
    false,
  );
  assert.equal(
    isJarExchangeConsignmentDelivery({
      orderType: 'merchant',
      merchantId: 'm1',
      customerId: null,
      items: [{ productCategory: 'STANDARD', productName: '一般商品' }],
    }),
    false,
  );
  assert.equal(
    isJarExchangeConsignmentDelivery({
      orderType: 'merchant',
      merchantId: 'm1',
      customerId: null,
      items: [{ productName: '換罐-牛肉凍乾' }],
    }),
    false,
  );
});

test('applyJarExchangeConsignmentPricing zeros amounts', () => {
  const payload = applyJarExchangeConsignmentPricing({
    orderType: 'merchant',
    source: 'consignment',
    merchantId: 'm1',
    customerId: null,
    items: [
      {
        productCategory: 'JAR_EXCHANGE',
        productName: '換罐-牛肉凍乾',
        unitPrice: 99,
        lineSubtotal: 198,
      },
    ],
    subtotal: 198,
    discount: 0,
    shippingFee: 0,
    total: 198,
    note: null,
  });
  assert.equal(payload.total, 0);
  assert.equal(payload.items[0].unitPrice, 0);
  assert.match(payload.note ?? '', /不計營收/);
});
