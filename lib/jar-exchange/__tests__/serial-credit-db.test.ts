import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';

const enabled = process.env.RF_ISOLATED_SERIAL_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('合成預購序號由聊天室、領取頁競爭登錄，只入帳一次，舊帳與錯店不得重入', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const { redeemJarCode } = await import('../redeem-code');
  const { getPointsBalance } = await import('../points');
  const { completeRefillDelivery } = await import('@/lib/refill/merchant');
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');
  const key = randomUUID();
  const serial = () => String(randomInt(10000000, 100000000));
  const [partner, other] = await Promise.all(['A', 'B'].map(label =>
    prisma.merchant.create({ data: { merchantId: key + label, name: 'CI 門市 ' + key + label } })));
  const store = await prisma.store.create({
    data: { slug: merchantToStoreSlug(partner.merchantId), name: partner.name, secretToken: randomUUID() },
  });
  const flavour = await prisma.refillFlavour.create({
    data: { code: key, name: '菜菜雞', weightGrams: 25, stocks: { create: { storeId: store.id, quantity: 1 } } },
  });
  const [member, stranger, differentStore] = await Promise.all([partner, partner, other].map((merchant, i) =>
    prisma.customer.create({ data: { customerId: key + i, name: 'CI ' + i, storeId: merchant.id } })));
  const customerId = member.id;
  const now = new Date();
  const base = {
    merchantId: partner.id, customerId, orderType: 'first', deliveryMode: 'first',
    baseAmount: 129, totalAmount: 129, requestedFlavourId: flavour.id, paidAt: now,
  };
  const order = await prisma.refillOrder.create({
    data: { ...base, status: 'paid_waiting_return', payments: { create: {
      status: 'paid', purpose: 'refill', amount: 129, merchantTradeNo: 'CI' + key.slice(0, 15), paidAt: now,
    } } },
  });
  const scope = { refillOrderId: order.id };
  const jar = await prisma.jarCode.create({ data: { code: serial() } });
  const ledger = () => prisma.memberPointsLedger.findMany({ where: { customerId } });
  const deny = async (id: string, code: string, receipt?: string) => {
    const r = await redeemJarCode(id, code, receipt ? { refillOrderId: receipt } : undefined);
    assert.ok(!r.ok && !r.alreadyCredited, 'denied entries must not reveal a personal balance');
  };
  await deny(customerId, jar.code, order.id);
  await deny(customerId, jar.code);
  assert.equal((await ledger()).length, 0);
  await completeRefillDelivery({
    merchantId: partner.id, orderId: order.id, actorId: key, flavourId: flavour.id,
    quantity: 1, newSerialRaw: jar.code, emptyJarConfirmed: false,
  });
  await deny(stranger.id, jar.code);
  await deny(differentStore.id, jar.code, order.id);
  await deny(customerId, jar.code, 'unrelated');
  assert.equal((await ledger()).length, 0);

  const parallel = await Promise.all([undefined, scope, undefined, scope].map(entry =>
    redeemJarCode(customerId, jar.code, entry)));
  assert.equal(parallel.filter(r => r.ok && r.pointsEarned === 1).length, 1);
  assert.equal(parallel.filter(r => !r.ok && r.status === 409 && r.alreadyCredited).length, 3);
  await deny(stranger.id, jar.code);
  await deny(differentStore.id, jar.code, order.id);
  const entries = await ledger();
  assert.equal(entries.length, 1);
  assert.deepEqual([entries[0].sourceRefId, entries[0].pointsChange, entries[0].balanceAfter], [jar.id, 1, 1]);
  assert.equal(await prisma.paymentOrder.count({ where: { refillOrderId: order.id } }), 1);
  assert.equal(await prisma.order.count({ where: { customerId } }), 0);
  assert.equal(await prisma.refillStockTxn.count({ where: { storeId: store.id } }), 1);

  const issued = { issuedAt: now, issuedMerchantId: partner.id, status: 'issued', redeemedByCustomerId: customerId };
  const historical = await prisma.jarCode.create({ data: { ...issued, code: serial() } });
  const prior = await prisma.refillOrder.create({ data: { ...base, status: 'completed', completedAt: now,
    newContainerSerial: historical.code, pointsAwardedAt: now } });
  await deny(customerId, historical.code);
  await prisma.memberPointsLedger.create({ data: {
    customerId, sourceType: 'refill_completed', sourceRefId: prior.id, pointsChange: 1, balanceAfter: 2,
  } });
  for (const entry of [undefined, { refillOrderId: prior.id }]) {
    const result = await redeemJarCode(customerId, historical.code, entry);
    assert.ok(!result.ok && result.alreadyCredited);
  }
  const ambiguous = await prisma.jarCode.create({ data: { ...issued, code: serial() } });
  await deny(customerId, ambiguous.code); // Issued, but without an order
  const duplicate = { ...base, status: 'completed', completedAt: now, newContainerSerial: ambiguous.code };
  const original = await prisma.refillOrder.create({ data: duplicate });
  await prisma.refillOrder.create({ data: { ...duplicate, customerId: stranger.id, status: 'cancelled' } });
  await deny(customerId, ambiguous.code);
  await deny(customerId, ambiguous.code, original.id);
  const wrongStore = await prisma.jarCode.create({ data: { code: serial(), issuedMerchantId: other.id } });
  await deny(customerId, wrongStore.code);
  const orphan = await prisma.jarCode.create({ data: { code: serial() } });
  await prisma.refillAuditLog.create({ data: { action: 'refill_delivered', actorType: 'merchant', serial: orphan.code } });
  await deny(customerId, orphan.code);
  assert.equal((await ledger()).length, 2);
  assert.equal(await getPointsBalance(prisma, customerId), 2);
  assert.equal(await prisma.order.count({ where: { customerId } }), 0);

  const nameOnly = await prisma.customer.create({ data: {
    customerId: key + 'legacy', name: 'CI 名稱相同', storeName: partner.name,
  } });
  const unassigned = await prisma.jarCode.create({ data: { code: serial() } });
  await deny(nameOnly.id, unassigned.code);
  const { readJarMember } = await import('../serial-credit');
  const orphanStore = await prisma.store.create({ data: {
    slug: 'orphan-' + key, name: partner.name, secretToken: randomUUID(),
  } });
  const bind = (storeId: string, signupStore: string | null) =>
    prisma.customer.update({ where: { id: nameOnly.id }, data: { storeId, signupStore } });
  // 舊門市只剩同名商家，不能把尚未使用的序號歸到那間店。
  await bind(orphanStore.id, null);
  await deny(nameOnly.id, unassigned.code);
  await bind(store.id, other.id);
  await deny(nameOnly.id, unassigned.code);
  assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { code: unassigned.code } })).status, 'unused');
  assert.equal(await getPointsBalance(prisma, nameOnly.id), 0);
  await prisma.merchant.create({ data: { merchantId: key + '-duplicate-name', name: partner.name } });
  await bind(store.slug, partner.merchantId);
  assert.deepEqual(await readJarMember(prisma, nameOnly.id), { merchantId: partner.id, hasBinding: true });
  await prisma.merchant.update({ where: { id: other.id }, data: { status: 'inactive' } });
  await bind(other.id, null);
  assert.deepEqual(await readJarMember(prisma, nameOnly.id), { merchantId: null, hasBinding: true });

  const reserved = await prisma.jarCode.create({ data: { ...issued, code: serial() } });
  await prisma.refillOrder.create({ data: {
    ...base, status: 'completed', completedAt: now, newContainerSerial: reserved.code,
  } });
  const next = await prisma.refillOrder.create({ data: {
    ...base, orderType: 'exchange', deliveryMode: 'exchange', baseAmount: 99, totalAmount: 99,
    paidAt: null, oldContainerSerial: reserved.code, status: 'draft',
  } });
  await prisma.jarCode.update({ where: { id: reserved.id }, data: { lockedByRefillOrderId: next.id } });
  const originalCredit = await redeemJarCode(customerId, reserved.code);
  assert.ok(originalCredit.ok && originalCredit.pointsEarned === 1);
  assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { id: reserved.id } })).lockedByRefillOrderId, next.id);
  assert.equal((await ledger()).length, 3);
  assert.equal(await getPointsBalance(prisma, customerId), 3);
  assert.equal(await prisma.order.count({ where: { customerId } }), 0);
});
