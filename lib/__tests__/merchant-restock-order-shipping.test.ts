import assert from 'node:assert/strict';
import test from 'node:test';
import { createRestockOrderWithShipment } from '../merchant-restock-order';

const items = [{ productId: 'p1', quantity: 1, weightGrams: null, unit: null }];
const products = [{ id: 'p1', name: '測試', sku: 'SKU' }];

function restockInput(
  carrier: string | null,
  recipient: {
    recipientName: string | null;
    recipientPhone: string | null;
    recipientAddress: string | null;
  },
  shippingMethod?: string,
) {
  return {
    merchantId: 'm1',
    items,
    products,
    carrier,
    notes: null,
    ...recipient,
    ...(shippingMethod ? { shippingMethod } : {}),
  };
}

test('進貨黑貓／送貨缺欄在寫入前拒絕', async () => {
  await assert.rejects(
    () =>
      createRestockOrderWithShipment(
        restockInput('黑貓', {
          recipientName: '店家',
          recipientPhone: '0911111111',
          recipientAddress: null,
        }),
      ),
    /請填寫收件地址/,
  );
  await assert.rejects(
    () =>
      createRestockOrderWithShipment(
        restockInput('送貨', {
          recipientName: '店家',
          recipientPhone: null,
          recipientAddress: '新北市淡水區測試路 1 號',
        }),
      ),
    /請填寫收件人電話/,
  );
});

test('POS 依 carrier 驗證，不受缺省 shippingMethod 影響', async () => {
  await assert.rejects(
    () =>
      createRestockOrderWithShipment(
        restockInput(
          '黑貓',
          {
            recipientName: '店家',
            recipientPhone: '0911111111',
            recipientAddress: null,
          },
          'delivery',
        ),
      ),
    /請填寫收件地址/,
  );
});

test('貓的娘家混合店家補貨不得建立一般主倉訂單或貨件', async () => {
  const directId = '3dfdef78-57e2-4753-9fb4-645393800c2d';
  const writes: string[] = [];
  const tx = {
    order: { findFirst: async () => null, create: async () => { writes.push('order'); return { id: 'isolated-order' }; } },
    shipment: { findFirst: async () => null, create: async () => { writes.push('shipment'); return { id: 'isolated-shipment' }; } },
  } as unknown as import('@prisma/client').Prisma.TransactionClient;
  const input = {
    ...restockInput('黑貓', { recipientName: '隔離測試', recipientPhone: '0900000000', recipientAddress: '隔離地址 禁止寄送' }),
    items: [...items, { productId: directId, quantity: 1, weightGrams: null, unit: null }],
    products: [{ ...products[0], price: 200 }, { id: directId, name: '隔離直寄', sku: 'CI-CATSHOME', price: 599 }],
  };
  await assert.rejects(() => createRestockOrderWithShipment(input, tx), /貓的娘家廠商直寄/);
  assert.deepEqual(writes, []);
});
