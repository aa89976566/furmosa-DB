import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';

const enabled = process.env.RF_ISOLATED_STOCK_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test';

test('兩位會員同搶最後一罐，保留、改款、逾時、重試及 POS 重送都不重複扣庫存', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  // Validate the target before loading Prisma. The disposable database owns these fixtures.
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url), 'Missing isolated database URL');
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash,
  'Expected the isolated loopback CI database');
  const saved = process.env;
  process.env = { ...saved, APP_ENV: 'test', EXTERNAL_EFFECTS_MODE: 'disabled', VERCEL_ENV: '' };
  t.after(() => { process.env = saved; });
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));

  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const shoppingRows = () => Promise.all([
    prisma.order.count(), prisma.lineShopPayment.count(), prisma.shipment.count(),
  ]);
  const before = await shoppingRows();
  const { createRefillOrder, cancelUnpaidRefillOrder, getRefillEligibility, getRefillOrderForCustomer } = await import('@/lib/refill/service');
  const { assertRefillStockAvailable, countRefillStockHolds, REFILL_DRAFT_WINDOW_MS } =
    await import('@/lib/refill/stock-holds');
  const { completeRefillDelivery } = await import('@/lib/refill/merchant');
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');

  const key = randomUUID();
  const merchant = await prisma.merchant.create({
    data: { merchantId: `ci-${key}`, name: `CI 測試店 ${key}` },
  });
  const store = await prisma.store.create({
    data: { slug: merchantToStoreSlug(merchant.merchantId), name: merchant.name, secretToken: `ci-${key}` },
  });
  const buyers = await Promise.all(['A', 'B'].map(name => prisma.customer.create({
    data: { customerId: `ci-${key}-${name}`, name: `CI 會員 ${name}`, storeId: merchant.id },
  })));
  const [chicken, beef] = await Promise.all(['菜菜雞', '棒棒牛'].map((name, index) =>
    prisma.refillFlavour.create({
      data: {
        code: `ci-${key}-${index}`, name, weightGrams: 25,
        stocks: { create: { storeId: store.id, quantity: 1 } },
      },
    })));

  const reserve = (customerId: string, requestedFlavourId: string) => createRefillOrder({
    customerId, requestedFlavourId, requestedOrderType: 'first', idempotencyKey: `line-refill-${randomUUID()}`,
  });
  const holds = (flavourId: string) => countRefillStockHolds(prisma, merchant.id, flavourId);
  const recheck = (flavourId: string, orderId: string) =>
    prisma.$transaction(tx => assertRefillStockAvailable(tx, merchant.id, flavourId, orderId));
  const onHand = async (flavourId: string) => (await prisma.merchantRefillStock.findUniqueOrThrow({
    where: { storeId_flavourId: { storeId: store.id, flavourId } },
  })).quantity;
  const soldOut = { code: 'FLAVOUR_OUT_OF_STOCK', status: 409 };
  const old = new Date(Date.now() - REFILL_DRAFT_WINDOW_MS - 60_000);

  const race = await Promise.allSettled(buyers.map(buyer => reserve(buyer.id, chicken.id)));
  const won = race.find(result => result.status === 'fulfilled');
  const lost = race.find(result => result.status === 'rejected');
  assert.ok(won?.status === 'fulfilled' && lost?.status === 'rejected');
  assert.equal(lost.reason.code, soldOut.code);
  assert.equal(lost.reason.status, soldOut.status);
  const first = won.value.order;
  const other = buyers.find(buyer => buyer.id !== first.customerId)!;
  assert.equal(await prisma.refillOrder.count({ where: { merchantId: merchant.id } }), 1);
  const recover = async (customerId: string, checkoutKey: string) =>
    (await getRefillEligibility({ customerId, customerName: '測試會員', checkoutKey })).recoveredOrderId;
  assert.equal(await recover(first.customerId, first.idempotencyKey!), first.id);
  assert.equal(await recover(other.id, first.idempotencyKey!), null);
  assert.equal(await recover(first.customerId, 'line-refill-' + randomUUID()), null);
  assert.equal((await reserve(first.customerId, chicken.id)).order.id, first.id);
  assert.equal(await holds(chicken.id), 1);
  assert.equal(await onHand(chicken.id), 1);
  await recheck(chicken.id, first.id);

  const menu = await getRefillEligibility({ customerId: other.id, customerName: other.name });
  assert.equal(menu.flavours.find(f => f.id === chicken.id)?.available, false);
  assert.equal(menu.flavours.find(f => f.id === beef.id)?.available, true);
  const alternative = (await reserve(other.id, beef.id)).order;
  assert.equal(await holds(beef.id), 1);
  const cancel = () => cancelUnpaidRefillOrder({ orderId: first.id, customerId: first.customerId });
  assert.equal((await cancel()).repeated, false);
  assert.equal((await cancel()).repeated, true);
  assert.equal(await holds(chicken.id), 0);
  assert.equal(await onHand(chicken.id), 1);

  // An old draft yields its slot. A stale checkout still has to recheck the new owner's hold.
  await prisma.refillOrder.update({ where: { id: alternative.id }, data: { createdAt: old } });
  assert.equal(await holds(beef.id), 0);
  const replacement = (await reserve(first.customerId, beef.id)).order;
  await assert.rejects(recheck(beef.id, alternative.id), soldOut);
  await recheck(beef.id, replacement.id);

  // Synthetic receipts only. No checkout, callback, gateway lookup or LINE identity.
  const retry = (await reserve(first.customerId, chicken.id)).order;
  assert.notEqual(retry.id, first.id);
  const trade = { merchantTradeNo: `CI${key.slice(0, 16)}`, purpose: 'refill', amount: 129, createdAt: old };
  await prisma.refillOrder.update({
    where: { id: retry.id },
    data: { status: 'payment_pending', createdAt: old, payments: { create: trade } },
  });
  assert.equal(await holds(chicken.id), 1);
  await assert.rejects(reserve(other.id, chicken.id), soldOut);
  await assert.rejects(cancelUnpaidRefillOrder({ orderId: retry.id, customerId: first.customerId }),
    { code: 'ORDER_CANNOT_BE_CANCELLED' });
  const where = { merchantTradeNo: trade.merchantTradeNo };
  await prisma.refillOrder.update({
    where: { id: retry.id },
    data: {
      status: 'payment_failed',
      payments: { update: { where, data: { status: 'failed', callbackPayload: { RtnCode: '10300066' } } } },
    },
  });
  assert.equal(await holds(chicken.id), 1, '舊版誤記為失敗的未決付款仍保留庫存');
  await prisma.paymentOrder.update({ where, data: { callbackPayload: { RtnCode: '0' } } });
  assert.equal(await holds(chicken.id), 0);

  const paid = (await reserve(other.id, chicken.id)).order;
  await assert.rejects(recheck(chicken.id, retry.id), soldOut);
  await prisma.refillOrder.update({
    where: { id: paid.id },
    data: {
      status: 'paid_waiting_return', createdAt: old, paidAt: old,
      payments: { create: { ...trade, merchantTradeNo: `OK${key.slice(0, 16)}`, status: 'paid', paidAt: old } },
    },
  });
  assert.equal(await holds(chicken.id), 1);
  assert.equal(await onHand(chicken.id), 1);
  const jar = await prisma.jarCode.create({ data: { code: String(randomInt(10_000_000, 100_000_000)) } });
  const delivery = {
    merchantId: merchant.id, orderId: paid.id, actorId: `ci-${key}`, flavourId: chicken.id,
    quantity: 1, newSerialRaw: jar.code, emptyJarConfirmed: false,
  };
  await assert.rejects(completeRefillDelivery({
    ...delivery, flavourId: beef.id, substitutionConfirmed: true,
  }), { code: 'INSUFFICIENT_STOCK' });
  assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { id: jar.id } })).status, 'unused');
  const receipts = await Promise.all([completeRefillDelivery(delivery), completeRefillDelivery(delivery)]);
  assert.deepEqual(receipts.map(result => result.repeated).sort(), [false, true]);
  assert.equal(await holds(chicken.id), 0);
  assert.equal(await onHand(chicken.id), 0);
  assert.equal(await holds(beef.id), 1);
  assert.equal(await onHand(beef.id), 1);
  assert.deepEqual(await prisma.refillStockTxn.findMany({
    where: { storeId: store.id },
    select: { flavourId: true, changeQty: true, quantityAfter: true, reason: true },
  }), [{ flavourId: chicken.id, changeQty: -1, quantityAfter: 0, reason: 'refill_delivery' }]);
  // Six failed attempts with the same timestamp, plus a completed order and a different member.
  const { memberPreorders } = await import('@/lib/refill/member-preorders');
  const customerId = paid.customerId;
  const ids = Array.from({ length: 6 }, (_, index) => 'open-' + key + '-' + index).reverse();
  const createdAt = new Date(Date.now() + 60_000);
  await prisma.refillOrder.createMany({ data: ids.map(id => ({
    id, createdAt, customerId, merchantId: merchant.id, requestedFlavourId: chicken.id,
    orderType: 'first', deliveryMode: 'first', baseAmount: 129, totalAmount: 129, status: 'payment_failed',
  })) });
  const start = await getRefillEligibility({ customerId, customerName: '測試' });
  assert.equal(start.moreOpenOrders, true);
  assert.deepEqual(start.openOrders.map(o => o.id), ids.slice(0, 5));
  const tail = await memberPreorders(customerId, 'open', ids[4]);
  assert.equal(tail.more, false);
  assert.deepEqual(tail.orders.map(o => o.id), [ids[5], alternative.id]);
  assert.equal(tail.orders[0].flavourName, '菜菜雞');
  assert.equal(tail.orders[0].storeName, merchant.name);
  assert.equal(tail.orders[0].statusLabel, '付款失敗');
  assert.ok(tail.orders.every(o => o.status !== 'completed' && !('payments' in o) && !('auditLogs' in o)));
  const history = await memberPreorders(customerId, 'recent', ids[4]);
  assert.ok(history.orders.some(o => o.status === 'completed'));
  await assert.rejects(() => memberPreorders(first.customerId, 'open', ids[4]), { code: 'ORDER_NOT_FOUND' });
  // An existing reservation keeps its NT$99 price but cannot fund another flavour.
  const owner = await prisma.customer.create({
    data: { customerId: `ci-${key}-owner`, name: 'CI 持罐會員', storeId: merchant.id },
  });
  const readOwner = () => getRefillEligibility({ customerId: owner.id, customerName: owner.name });
  const another = (requestedFlavourId: string) => createRefillOrder({
    customerId: owner.id, requestedFlavourId, requestedOrderType: 'exchange',
  });
  assert.equal((await readOwner()).hasAvailableJar, false);
  const owned = await prisma.jarCode.create({ data: {
    code: String(randomInt(10_000_000, 100_000_000)), redeemedByCustomerId: owner.id, status: 'used',
    redeemedAt: old, returnedMerchantId: merchant.id,
  } });
  await prisma.merchantRefillStock.updateMany({ where: { storeId: store.id }, data: { quantity: 3 } });
  assert.equal((await readOwner()).hasAvailableJar, true);
  const held = (await another(chicken.id)).order;
  assert.equal((await getRefillOrderForCustomer(held.id, owner.id)).canSelectAnotherFlavour, true);
  const heldMenu = await readOwner();
  assert.equal(heldMenu.hasIssuedJar, true);
  assert.equal(heldMenu.hasAvailableJar, false);
  assert.equal(heldMenu.amount, 99);
  assert.equal((await another(chicken.id)).order.id, held.id);
  await assert.rejects(another(beef.id), { code: 'NO_RETURNABLE_JAR' });
  assert.equal((await readOwner()).openOrders.length, 1);
  await cancelUnpaidRefillOrder({ orderId: held.id, customerId: owner.id });
  assert.equal((await readOwner()).hasAvailableJar, true);
  await t.test('同一罐只收回一次，保留原本的集點，新罐只計持有、不先入點', async () => {
    const credit = await prisma.memberPointsLedger.create({ data: {
      customerId: owner.id, sourceType: 'jar_code_redeem', sourceRefId: owned.id, pointsChange: 1, balanceAfter: 1,
    } });
    let previous = owned;
    for (const kind of ['used', 'issued'] as const) {
      const exchange = (await another(chicken.id)).order;
      assert.equal(exchange.oldContainerSerial, previous.code);
      const next = await prisma.jarCode.create({ data: { code: String(randomInt(10_000_000, 100_000_000)) } });
      await prisma.refillOrder.update({ where: { id: exchange.id }, data: {
        status: 'paid_waiting_return', paidAt: new Date(),
        payments: { create: { ...trade, merchantTradeNo: kind + key.slice(0, 12), status: 'paid', amount: 99, paidAt: new Date() } },
      } });
      const pickup = {
        ...delivery, emptyJarConfirmed: true, orderId: exchange.id, newSerialRaw: next.code,
        ...(kind === 'issued' ? { flavourId: beef.id, substitutionConfirmed: true } : {}),
      };
      const prior = { id: previous.id };
      const beforeQty = await onHand(pickup.flavourId);
      const reservedQty = await onHand(chicken.id);
      await prisma.jarCode.update({ where: prior, data: { redeemedByCustomerId: other.id } });
      await assert.rejects(completeRefillDelivery(pickup), { code: 'SERIAL_NOT_OWNED' });
      await prisma.jarCode.update({ where: prior, data: { redeemedByCustomerId: owner.id, returnedAt: old } });
      await assert.rejects(completeRefillDelivery(pickup), { code: 'SERIAL_NOT_OWNED' });
      assert.equal((await readOwner()).issuedJarCount, 0);
      await prisma.jarCode.update({ where: prior, data: { returnedAt: null } });
      await prisma.jarCode.update({ where: prior, data: { lockedByRefillOrderId: held.id } });
      await assert.rejects(completeRefillDelivery(pickup), { code: 'SERIAL_NOT_OWNED' });
      assert.equal(await onHand(pickup.flavourId), beforeQty);
      assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { id: next.id } })).status, 'unused');
      await prisma.jarCode.update({ where: prior, data: { lockedByRefillOrderId: exchange.id } });
      const attempts = await Promise.all([completeRefillDelivery(pickup), completeRefillDelivery(pickup)]);
      assert.deepEqual(attempts.map(r => r.repeated).sort(), [false, true]);
      assert.equal(await onHand(pickup.flavourId), beforeQty - 1);
      if (kind === 'issued') assert.equal(await onHand(chicken.id), reservedQty);
      const entry = (await memberPreorders(owner.id, 'recent')).orders.find(row => row.id === exchange.id);
      assert.equal(entry?.flavourName, chicken.name);
      assert.equal(entry?.deliveredFlavourName, kind === 'issued' ? beef.name : undefined);
      assert.equal(entry?.status, 'completed');
      assert.equal(entry?.totalAmount, 99);
      const returned = await prisma.jarCode.findUniqueOrThrow({ where: prior });
      const completed = await prisma.refillOrder.findUniqueOrThrow({ where: { id: exchange.id } });
      assert.ok(returned.returnedAt);
      assert.deepEqual(returned.returnedAt, completed.oldContainerReturnedAt);
      assert.equal(returned.returnedMerchantId, merchant.id);
      assert.deepEqual(returned.redeemedAt, previous.redeemedAt);
      assert.equal(returned.status, kind === 'used' ? 'used' : 'returned');
      assert.equal((await readOwner()).issuedJarCount, 1);
      assert.deepEqual(await prisma.memberPointsLedger.findMany({ where: { customerId: owner.id } }), [credit]);
      previous = next;
    }
  });
  const { loadRefillHistoryAudit } = await import('@/lib/refill/history-audit');
  const report = await loadRefillHistoryAudit(prisma);
  const completedIds = (await prisma.refillOrder.findMany({
    where: { merchantId: merchant.id, status: 'completed' }, select: { id: true },
  })).map(o => o.id);
  assert.equal(completedIds.length, 3);
  assert.ok(report.anomalies.every(row => row.type !== 'DELIVERED_WITHOUT_STOCK_TXN' ||
    !row.orderIds.some(id => completedIds.includes(id))));
  assert.ok(report.anomalies.every(row => row.key !== 'appointment:null'));
  assert.deepEqual(await shoppingRows(), before, '換罐預購與領取不建立一般購物訂單、付款或出貨單');
});
