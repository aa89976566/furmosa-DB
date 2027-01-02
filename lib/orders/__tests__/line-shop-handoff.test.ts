import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isLambwolfPreorderSku,
  planLineShopFinancialEvent,
  planLineShopPaymentHandoff,
  planLineShopPreorderRelease,
  readLineShopRecipientFromNote,
} from '@/lib/orders/line-shop-handoff';

const baseOrder = {
  source: 'line',
  externalStore: 'line-chat',
  paymentStatus: 'unpaid',
  paidAt: null as Date | null,
  status: 'draft',
  shippingMethod: 'convenience',
  shippingAddress: '忠孝門市 123456',
  cvsBrand: '711',
  cvsStoreId: null,
  cvsStoreName: '忠孝門市 123456',
  customerId: null,
  customer: null,
  note: [
    '[LINE 對話購物｜人工轉帳待核帳]',
    '收件人：王小明',
    '手機：0912345678',
    '7-ELEVEN 門市：忠孝門市 123456',
    '轉帳末五碼：12345',
  ].join('\n'),
  items: [{
    productId: 'product-1',
    productName: '雞肉凍乾',
    sku: 'FD-CHICKEN-30',
    quantity: 2,
    weightGrams: 30,
    variantKey: 'tier-1',
    unit: 'g',
  }],
  shipments: [] as Array<{ status: string }>,
};

test('reads only the fixed LINE shop recipient labels', () => {
  assert.deepEqual(readLineShopRecipientFromNote(baseOrder.note), {
    name: '王小明',
    phone: '0912345678',
  });
  assert.deepEqual(readLineShopRecipientFromNote('一般備註\n手機：0912345678'), {
    name: null,
    phone: '0912345678',
  });
});

test('paid LINE chat order creates one structured 7-ELEVEN shipment plan', () => {
  const now = new Date('2026-12-04T16:30:00.000Z');
  const plan = planLineShopPaymentHandoff(baseOrder, 'paid', now);
  assert.deepEqual(plan.orderData, { paymentStatus: 'paid', status: 'confirmed', paidAt: now });
  assert.deepEqual(plan.shipment, {
    type: 'customer_order',
    status: 'pending',
    customerId: null,
    recipientName: '王小明',
    recipientPhone: '0912345678',
    recipientAddress: '忠孝門市 123456',
    carrier: '7-11',
    notes: 'LINE 對話購物｜人工轉帳已核帳',
    items: [{
      productId: 'product-1',
      productName: '雞肉凍乾',
      sku: 'FD-CHICKEN-30',
      quantity: 2,
      weightGrams: 30,
      variantKey: 'tier-1',
      unit: 'g',
    }],
  });
});

test('unpaid and non-LINE orders keep the existing payment-only behavior', () => {
  assert.deepEqual(planLineShopPaymentHandoff(baseOrder, 'unpaid'), {
    orderData: { paymentStatus: 'unpaid' },
    shipment: null,
  });
  assert.deepEqual(planLineShopPaymentHandoff({ ...baseOrder, source: 'manual' }, 'paid'), {
    orderData: { paymentStatus: 'paid' },
    shipment: null,
  });
});

test('an active shipment prevents duplicate LINE shipment creation', () => {
  const now = new Date('2026-12-04T16:30:00.000Z');
  assert.deepEqual(
    planLineShopPaymentHandoff({ ...baseOrder, shipments: [{ status: 'pending' }] }, 'paid', now),
    { orderData: { paymentStatus: 'paid', status: 'confirmed', paidAt: now }, shipment: null },
  );
});

test('repeated paid status and later refund preserve the first paidAt', () => {
  const firstPaidAt = new Date('2026-12-04T16:30:00.000Z');
  const later = new Date('2026-12-05T12:00:00.000Z');
  assert.deepEqual(
    planLineShopPaymentHandoff({
      ...baseOrder,
      paymentStatus: 'paid',
      paidAt: firstPaidAt,
      shipments: [{ status: 'pending' }],
    }, 'paid', later).orderData,
    { paymentStatus: 'paid', status: 'confirmed' },
  );
  assert.deepEqual(
    planLineShopPaymentHandoff({ ...baseOrder, paymentStatus: 'paid', paidAt: firstPaidAt }, 'refunded', later).orderData,
    { paymentStatus: 'refunded' },
  );
});

test('paid to refunded plans one reversal of the original payment event', () => {
  const refundedAt = new Date('2026-12-05T12:00:00.000Z');
  assert.deepEqual(
    planLineShopFinancialEvent({ ...baseOrder, paymentStatus: 'paid', paidAt: new Date('2026-12-04T16:30:00.000Z') }, 'refunded', refundedAt),
    { kind: 'reversal', occurredAt: refundedAt },
  );
});

test('first paid transition plans a payment event and repeated paid plans none', () => {
  const paidAt = new Date('2026-12-05T12:00:00.000Z');
  assert.deepEqual(planLineShopFinancialEvent(baseOrder, 'paid', paidAt), { kind: 'payment_confirmed', occurredAt: paidAt });
  assert.equal(planLineShopFinancialEvent({ ...baseOrder, paymentStatus: 'paid', paidAt }, 'paid', paidAt), null);
});

test('historical paid order without paidAt is not silently backfilled', () => {
  const later = new Date('2026-12-05T12:00:00.000Z');
  assert.deepEqual(
    planLineShopPaymentHandoff({
      ...baseOrder,
      paymentStatus: 'paid',
      paidAt: null,
      shipments: [{ status: 'pending' }],
    }, 'paid', later).orderData,
    { paymentStatus: 'paid', status: 'confirmed' },
  );
});

test('a cancelled shipment may be replaced after payment', () => {
  const plan = planLineShopPaymentHandoff(
    { ...baseOrder, shipments: [{ status: 'cancelled' }] },
    'paid',
  );
  assert.ok(plan.shipment);
});

test('paid LINE order fails closed when recipient data or items are incomplete', () => {
  assert.throws(
    () => planLineShopPaymentHandoff({ ...baseOrder, note: null }, 'paid'),
    /收件人姓名、手機/,
  );
  assert.throws(
    () => planLineShopPaymentHandoff({ ...baseOrder, shippingAddress: null }, 'paid'),
    /收件地址或門市/,
  );
  assert.throws(
    () => planLineShopPaymentHandoff({ ...baseOrder, items: [] }, 'paid'),
    /商品明細/,
  );
});

test('registered customer is a safe fallback for name and phone', () => {
  const plan = planLineShopPaymentHandoff({
    ...baseOrder,
    shippingMethod: 'home',
    shippingAddress: '台北市中山區範例路 1 號',
    cvsBrand: null,
    cvsStoreName: null,
    note: '[LINE 對話購物｜人工轉帳待核帳]',
    customerId: 'customer-1',
    customer: { name: '林小華', phone: '0987654321' },
  }, 'paid');
  assert.equal(plan.shipment?.recipientName, '林小華');
  assert.equal(plan.shipment?.recipientPhone, '0987654321');
  assert.equal(plan.shipment?.carrier, '黑貓');
});

const preorderItem = { ...baseOrder.items[0], sku: 'FM-LW-Q45', productName: 'Lambwolf preorder' };

test('preorder scope matches only the forty supplier quote SKUs', () => {
  for (let n = 10; n <= 49; n++) assert.equal(isLambwolfPreorderSku('FM-LW-Q' + n), true);
  for (const sku of ['FM-LW-Q9', 'FM-LW-Q50', 'FM-LW-Q450', 'FM-LW-Q45-X', 'FD-CHICKEN-30', null]) assert.equal(isLambwolfPreorderSku(sku), false);
});

test('paid preorder confirms the financial event but holds shipment', () => {
  const now = new Date('2027-01-02T16:00:00Z');
  const order = { ...baseOrder, items: [preorderItem] };
  assert.deepEqual(planLineShopPaymentHandoff(order, 'paid', now), { orderData: { paymentStatus: 'paid', paidAt: now, status: 'confirmed' }, shipment: null });
  assert.deepEqual(planLineShopFinancialEvent(order, 'paid', now), { kind: 'payment_confirmed', occurredAt: now });
  assert.equal(planLineShopFinancialEvent({ ...order, paidAt: now, paymentStatus: 'paid' }, 'paid'), null);
});

test('paid mixed order and repeated paid status do not auto-ship preorder', () => {
  const order = { ...baseOrder, items: [...baseOrder.items, preorderItem] };
  assert.equal(planLineShopPaymentHandoff(order, 'paid').shipment, null);
  assert.equal(planLineShopPaymentHandoff({ ...order, paymentStatus: 'paid', paidAt: new Date(), shipments: [{ status: 'cancelled' }] }, 'paid').shipment, null);
  assert.ok(planLineShopPaymentHandoff({ ...baseOrder, items: [{ ...preorderItem, sku: 'FM-LW-Q450' }] }, 'paid').shipment);
});

test('preorder still requires complete recipient information', () => {
  assert.throws(() => planLineShopPaymentHandoff({ ...baseOrder, items: [preorderItem], note: null }, 'paid'), /收件人姓名、手機/);
});


test('paid receipt release is explicit, whole-order and duplicate-safe', () => {
  const order = {...baseOrder, status:'confirmed', paymentStatus:'paid', paidAt:new Date(),items:[...baseOrder.items,preorderItem]};
  assert.equal(planLineShopPaymentHandoff(order,'paid').shipment,null);
  assert.equal(planLineShopPreorderRelease(order).shipment?.items.length,order.items.length);
  assert.equal(planLineShopPreorderRelease({...order,status:'draft'}).shipment?.items.length,order.items.length);
  assert.equal(planLineShopPreorderRelease({...order,shipments:[{status:'pending'}]}).shipment,null);
  assert.throws(()=>planLineShopPreorderRelease({...order,paymentStatus:'unpaid'}),/不是已核帳/);
});


test('ORM order items never leak order-only ids or pricing fields into nested shipment creation', () => {
  const row = {...preorderItem, id:'order-row', orderId:'origin', unitPrice:439, subtotal:439, isGift:false};
  const order = {...baseOrder, status:'draft', paymentStatus:'paid', paidAt:new Date(),items:[row]};
  assert.deepEqual(planLineShopPreorderRelease(order).shipment?.items,[preorderItem]);
});
