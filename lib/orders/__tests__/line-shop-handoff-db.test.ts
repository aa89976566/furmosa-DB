import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_HANDOFF_TEST === '1' && process.env.CI === 'true'
  && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test'
  && process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('人工轉帳核帳、出貨及退款共用原單，重送只能建立一筆待出貨與一筆收款', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const target = new URL(process.env.DATABASE_URL!);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const saved = process.env;
  process.env = { ...saved, FINANCIAL_LEDGER_DUAL_WRITE: '1' };
  t.after(() => { process.env = saved; });
  const { prisma } = await import('@/lib/prisma');
  const { applyOrderPaymentTx, guardLineShopOrderEditTx } = await import('../apply-order-payment');
  const { lineShopShipmentRepair } = await import('../line-shop-handoff');
  const { registerLineShopPayment, acceptsLineShopCardPayments } = await import('@/lib/line/shop-card-payment-service');
  const { reportShopTransfer, shopPaymentState } = await import('@/lib/line/shop-transfer');
  t.after(() => prisma.$disconnect());
  assert.equal(acceptsLineShopCardPayments(), false);
  const sku = 'CI-' + randomUUID();
  const product = await prisma.product.create({ data: { productId: sku, sku, name: 'CI 商品', price: 152 } });
  const uid = 'U' + randomUUID().replaceAll('-', '');
  const create = (source = 'line', externalStore = 'line-chat') => prisma.order.create({
    data: {
      orderNumber: 'LINE-CI-' + randomUUID(), externalOrderId: randomUUID(), source, externalStore,
      note: '收件人：測試收件人\n手機：0900000000', subtotal: 304, shippingFee: 60, total: 364,
      shippingMethod: 'convenience', cvsBrand: '711', shippingAddress: 'CI 門市 123456',
      items: { create: { productId: product.id, productName: product.name, sku,
        quantity: 2, unitPrice: 152, subtotal: 304, variantKey: 'CI-large', weightGrams: 50 } },
    },
  });
  const hq = (id: string, next = 'paid') => prisma.$transaction(tx =>
    applyOrderPaymentTx(tx, id, next, { kind: 'hq', userId: 'ci-operator' }));
  const { id } = await create();
  const read = () => prisma.order.findUniqueOrThrow({ where: { id }, include: {
    lineShopPayment: true, items: true, shipments: { include: { items: true } }, customer: true,
  } });
  await registerLineShopPayment(prisma, await read(), uid);
  assert.equal(await reportShopTransfer(prisma, await read(), uid, undefined, '00123'), true);
  assert.equal((await read()).shipments.length, 0);
  const repair = (orderId: string) => prisma.$transaction(tx =>
    applyOrderPaymentTx(tx, orderId, 'paid', { kind: 'hq', userId: 'ci-operator', shipmentOnly: true }));
  await assert.rejects(repair(id), /無法補建/);
  await Promise.all([hq(id), hq(id)]);
  const paid = await read();
  assert.ok(paid.paidAt);
  assert.equal(paid.status, 'confirmed');
  assert.equal(paid.paymentStatus, 'paid');
  assert.equal(paid.shippingFeeType, 'prepaid');
  assert.equal(paid.total, 364);
  assert.equal(shopPaymentState(paid, uid), 'paid');
  assert.equal(paid.shipments.length, 1);
  const [shipment] = paid.shipments;
  assert.equal(lineShopShipmentRepair(paid), null);
  await assert.rejects(prisma.$transaction(tx => guardLineShopOrderEditTx(tx, id)), /原訂單/);
  for (const edit of [{ source: 'manual' }, { subtotal: 100 }, { paymentStatus: 'unpaid' }, { shippingFeeType: 'free' }]) {
    await assert.rejects(prisma.$transaction(tx => guardLineShopOrderEditTx(tx, id, { ...paid, ...edit })), /原訂單/);
  }
  const original = await prisma.$transaction(tx => guardLineShopOrderEditTx(tx, id, paid));
  assert.equal(original?.total, 364);
  assert.equal(original.shippingFee, 60);
  assert.equal(shipment.type, 'customer_order');
  assert.equal(shipment.status, 'pending');
  assert.equal(shipment.carrier, '7-11');
  assert.equal(shipment.recipientAddress, 'CI 門市 123456');
  assert.match(shipment.notes ?? '', /人工轉帳已核帳/);
  assert.deepEqual(shipment.items.map(i => [i.productId, i.quantity, i.variantKey, i.weightGrams]),
    [[product.id, 2, 'CI-large', 50]]);
  await prisma.order.update({ where: { id }, data: { status: 'shipped' } });
  await hq(id);
  assert.equal((await read()).status, 'shipped');
  await Promise.all([hq(id, 'refunded'), hq(id, 'refunded')]);
  const refunded = await read();
  assert.equal(refunded.paymentStatus, 'refunded');
  assert.deepEqual(refunded.paidAt, paid.paidAt);
  assert.equal(refunded.shipments.length, 1);
  const events = await prisma.financialEvent.findMany({ where: { orderId: id } });
  assert.equal(events.length, 2);
  const income = events.find(e => e.eventType === 'payment_confirmed')!;
  const reversal = events.find(e => e.eventType === 'reversal')!;
  assert.equal(income.amountTwd, 364);
  assert.equal(income.actorId, 'ci-operator');
  assert.equal(reversal.amountTwd, -364);
  assert.equal(reversal.reversesEventId, income.id);
  await assert.rejects(hq(id), /退款/);

  const changed = await create();
  await registerLineShopPayment(prisma, changed, uid);
  const where = { id: changed.id };
  await prisma.order.update({ where, data: { total: 363.5 } });
  await assert.rejects(hq(changed.id), /金額/);
  await prisma.order.update({ where, data: { total: 364, shippingAddress: null } });
  await assert.rejects(hq(changed.id), /門市/);
  await prisma.order.update({ where, data: { shippingAddress: 'CI 門市 123456' } });
  await prisma.lineShopPayment.update({ where: { orderId: changed.id }, data: { status: 'card_open' } });
  await assert.rejects(hq(changed.id), /原付款狀態/);
  await prisma.order.update({ where, data: { status: 'cancelled' } });
  await assert.rejects(hq(changed.id), /取消/);
  assert.equal((await prisma.order.findUniqueOrThrow({ where })).paymentStatus, 'unpaid');
  assert.equal(await prisma.shipment.count({ where: { orderId: changed.id } }), 0);
  assert.equal(await prisma.financialEvent.count({ where: { orderId: changed.id } }), 0);

  const legacy = await create();
  await hq(legacy.id);
  assert.equal(await prisma.shipment.count({ where: { orderId: legacy.id } }), 1);
  const manual = await create('manual', 'legacy');
  await hq(manual.id);
  const other = await prisma.order.findUniqueOrThrow({ where: { id: manual.id } });
  assert.equal(other.paymentStatus, 'paid');
  assert.equal(other.status, 'draft');
  assert.equal(await prisma.shipment.count({ where: { orderId: manual.id } }), 0);

  // Verified collection survives missing legacy delivery data. Recovery must not collect again.
  const incomplete = await create();
  const cardId = incomplete.id;
  const card = await prisma.lineShopPayment.create({ data: {
    orderId: cardId, amount: 364, merchantTradeNo: randomUUID(), lineUserId: uid,
    status: 'card_open', expiresAt: new Date(Date.now() + 60_000),
  } });
  const cardOrder = () => prisma.order.findUniqueOrThrow({
    where: { id: cardId }, include: { lineShopPayment: true, shipments: true, customer: true, items: true },
  });
  const paidAt = new Date();
  const providerTradeNo = randomUUID();
  await prisma.$transaction(async tx => {
    await tx.order.update({ where: { id: cardId }, data: { shippingAddress: null } });
    await tx.lineShopPayment.update({ where: { id: card.id }, data: { status: 'paid', paidAt, providerTradeNo } });
    await applyOrderPaymentTx(tx, cardId, 'paid', {
      kind: 'ecpay', paymentId: card.id, merchantTradeNo: card.merchantTradeNo, providerTradeNo, paidAt,
    });
  });
  const received = await cardOrder();
  assert.equal(received.paymentStatus, 'paid');
  assert.equal(received.shipments.length, 0);
  assert.equal(lineShopShipmentRepair(received), 'incomplete');
  assert.equal(lineShopShipmentRepair({ ...received, paidAt: null }), 'review');
  await assert.rejects(repair(cardId), /無法補建/);
  await prisma.order.update({ where: { id: cardId }, data: { shippingAddress: '補登門市 123456' } });
  assert.equal(lineShopShipmentRepair(await cardOrder()), 'ready');
  await Promise.all([repair(cardId), repair(cardId)]);
  const restored = await cardOrder();
  assert.equal(restored.shipments.length, 1);
  assert.equal(restored.shipments[0].recipientAddress, '補登門市 123456');
  assert.match(restored.shipments[0].notes ?? '', /信用卡已付款/);
  assert.equal(restored.status, 'confirmed');
  assert.deepEqual(restored.paidAt, paidAt);
  assert.equal(lineShopShipmentRepair(restored), null);
  const cardEvents = await prisma.financialEvent.findMany({ where: { orderId: cardId } });
  assert.deepEqual(cardEvents.map(e => [e.eventType, e.amountTwd, e.actorType]), [['payment_confirmed', 364, 'ecpay']]);
  assert.equal(await prisma.automationJob.count({ where: { entityId: cardId } }), 0);
  const audits = await prisma.statusAuditLog.findMany({ where: { entityId: cardId } });
  assert.deepEqual(audits.map(a => a.newStatus).sort(), ['missing_details', 'recovered']);
});
