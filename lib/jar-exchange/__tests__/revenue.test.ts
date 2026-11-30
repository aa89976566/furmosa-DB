import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyJarExchangeConsignmentPricing,
  isJarExchangeConsignmentDelivery,
  isJarExchangeProductLine,
  recordJarExchangeSaleOnRedeem,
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

test('a jar linked to a completed paid refill does not create another sale even for a different member', async () => {
  const db = {
    jarCode: {
      findUnique: async () => ({ id: 'new-jar', code: '87654321', productSku: 'REFILL' }),
    },
    refillOrder: {
      findMany: async (query: unknown) => {
        assert.deepEqual(query, {
          take: 2,
          where: {
            newContainerSerial: '87654321',
            status: 'completed',
            OR: [
              { paidAt: { not: null } },
              { payments: { some: { purpose: 'refill', status: 'paid' } } },
            ],
          },
          select: {
            id: true,
            customerId: true,
            orderType: true,
            deliveryMode: true,
            oldContainerReturnedAt: true,
            pointsAwardedAt: true,
          },
        });
        return [{ id: 'already-paid-refill', customerId: 'original-member' }];
      },
    },
    order: {
      findFirst: async () => assert.fail('An already-paid refill must not enter the standalone sale path'),
    },
  } as unknown as Parameters<typeof recordJarExchangeSaleOnRedeem>[3];

  assert.equal(await recordJarExchangeSaleOnRedeem('member', 'new-jar', '87654321', db), null);
});
