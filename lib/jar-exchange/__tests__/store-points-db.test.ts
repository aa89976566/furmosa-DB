import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { appendLinkedPointsLedger, InsufficientPointsError } from '../points';
import {
  getMemberStorePointsBalance, getStorePointsBalance, recordStorePointsAttribution,
  resolveMemberPointsStore, storePointsSql,
} from '../store-points';

const enabled = process.env.RF_ISOLATED_COUPON_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' &&
  process.env.APP_ENV === 'test' && process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('同一會員各店獨立集點，變更綁定不搬點，歷史來源衝突不誤算可用額', {
  skip: enabled ? false : 'requires the opt-in disposable coupon CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const client = new PrismaClient({ datasources: { db: { url: url.href } } });
  t.after(() => client.$disconnect());
  const rollback = new Error('test complete');
  await assert.rejects(client.$transaction(async tx => {
    const key = randomUUID();
    const name = '同名門市 ' + key;
    const branch = async (label: string) => {
      const code = 'CI-' + label + '-' + key;
      const merchant = await tx.merchant.create({ data: { merchantId: code, name } });
      const store = await tx.store.create({ data: {
        slug: code.toLowerCase().replaceAll('-', '_'), name, secretToken: randomUUID(),
      } });
      return { store, merchant };
    };
    const a = await branch('A');
    const b = await branch('B');
    const { id } = await tx.customer.create({ data: {
      customerId: key, name: '合成會員', storeId: a.merchant.id, signupStore: a.store.slug,
    } });
    const another = await tx.customer.create({ data: { customerId: key + '-2', name: '其他會員' } });
    let total = 0;
    let tick = Date.UTC(2031, 0, 1);
    const entry = async (sourceType: string, pointsChange: number, ref: string, store?: string) => {
      total += pointsChange;
      const row = await tx.memberPointsLedger.create({ data: {
        customerId: id, sourceType, pointsChange, sourceRefId: ref, balanceAfter: total,
        note: 'store:v1:' + b.store.id, createdAt: new Date(++tick),
      } });
      if (store) await recordStorePointsAttribution(tx, row.id, store);
      return row.id;
    };
    const read = (store: string) => getStorePointsBalance(tx, id, store);
    const current = () => getMemberStorePointsBalance(tx, id);
    const serial = () => String(randomInt(10000000, 100000000));
    const jar = (merchantId: string, customerId = id, issuedMerchantId?: string) => tx.jarCode.create({
      data: { code: serial(), status: 'used', redeemedAt: new Date(),
        redeemedByCustomerId: customerId, returnedMerchantId: merchantId, issuedMerchantId },
    });
    const order = (newContainerSerial: string) => tx.refillOrder.create({ data: {
      customerId: id, merchantId: a.merchant.id, status: 'completed', newContainerSerial,
      orderType: 'first', baseAmount: 129, totalAmount: 129, completedAt: new Date(), paidAt: new Date(),
    } });
    assert.equal((await resolveMemberPointsStore(tx, id, a.merchant.id))?.storeKey, a.store.id);
    assert.equal(await resolveMemberPointsStore(tx, id, b.merchant.id), null);
    await entry('manual_adjustment', 20, randomUUID());
    assert.equal(await current(), 0, 'unmarked old points remain unassigned even with a store-like note');
    await entry('manual_adjustment', 8, randomUUID(), a.store.id);
    const original = await jar(a.merchant.id, id, a.merchant.id);
    await entry('jar_code_redeem', 1, original.id);
    await entry('jar_code_redeem', 1, (await jar(b.merchant.id)).id);
    await entry('refill_completed', 1, (await order(original.code)).id);
    assert.equal(await current(), 9, 'same physical jar must not be credited twice');
    for (const alias of [a.store.id, a.store.slug, a.merchant.id, a.merchant.merchantId]) {
      assert.equal(await read(alias), 9);
    }
    assert.equal(await read(b.store.id), 1);
    assert.equal(await getStorePointsBalance(tx, id, a.store.id, b.store.slug), 0);
    assert.equal(await getStorePointsBalance(tx, id, 'unknown', a.store.slug), 0);
    const card = await tx.$queryRaw<{ available: number }[]>`
      SELECT ${storePointsSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`)} AS available
      FROM "Customer" c WHERE c.id = ${id}
    `;
    assert.equal(card[0].available, 9);
    await entry('refill_completed', 1, (await order(serial())).id);
    assert.equal(await current(), 10);
    await tx.customer.update({ where: { id }, data: { storeId: b.store.slug, signupStore: b.store.id } });
    await tx.store.update({ where: { id: a.store.id }, data: { name: name + ' 已更名' } });
    await tx.merchant.update({ where: { id: a.merchant.id }, data: { status: 'inactive' } });
    assert.equal(await current(), 1);
    assert.equal(await read(a.store.id), 10, 'rename and deactivation retain the original store balance');
    const coupon = await tx.groomingCoupon.create({ data: {
      customerId: id, couponCode: key, storeId: a.store.slug, storeName: name,
      pointsUsed: 10, expiresAt: new Date(0), status: 'expired', discountAmount: 250,
    } });
    await entry('grooming_coupon_redemption', -10, coupon.id);
    assert.equal(await read(a.merchant.merchantId), 0);
    assert.equal(await current(), 1, 'a historical voucher never debits the new store');
    await entry('jar_code_redeem', 1, (await jar(b.merchant.id, another.id)).id);
    await entry('jar_code_redeem', 1, (await jar(b.merchant.id, id, a.merchant.id)).id);
    await entry('jar_code_redeem', 1, randomUUID());
    assert.equal(await current(), 1, 'other owner, conflicting merchant and orphan credits are unassigned');
    await entry('campaign_bonus', 3, randomUUID(), b.store.id);
    await entry('reward_redemption', -1, randomUUID(), b.store.id);
    assert.equal(await current(), 3);
    const conflict = await entry('manual_adjustment', 10, randomUUID(), b.store.id);
    await recordStorePointsAttribution(tx, conflict, a.store.id);
    assert.equal(await current(), 3, 'two conflicting store markers cannot credit either branch');
    await entry('manual_adjustment', -2, randomUUID());
    assert.equal(await current(), 1, 'reserve unassigned historical debits');
    assert.equal(await read(a.store.slug), 0);
    await tx.customer.update({ where: { id }, data: { signupStore: a.store.slug } });
    assert.equal(await current(), 0);
    assert.equal(await resolveMemberPointsStore(tx, id), null);
    const lone = await tx.merchant.create({ data: { merchantId: 'legacy-' + key, name } });
    await tx.customer.update({ where: { id }, data: { storeId: null, signupStore: lone.id } });
    assert.equal((await resolveMemberPointsStore(tx, id))?.storeKey, lone.id);
    assert.equal(await current(), 0);
    const oldOrder = await order('');
    await entry('refill_completed', 1, oldOrder.id);
    await entry('refill_completed', 1, oldOrder.id);
    await entry('manual_adjustment', 2, randomUUID(), a.store.id);
    assert.equal(await read(a.store.slug), 3, 'an earlier unknown debit cannot consume newly earned points');
    const c = await branch('C');
    await tx.customer.update({ where: { id }, data: { storeId: c.store.id, signupStore: c.store.slug } });
    await entry('manual_adjustment', 10, randomUUID(), c.store.id);
    assert.equal(await current(), 10, 'first deposit at a new store after an unassigned -2');
    assert.equal(await read(b.merchant.id), 1, 'the original store still reserves two points');
    const newCoupon = await tx.groomingCoupon.create({ data: {
      customerId: id, couponCode: key + '-C', storeId: c.store.id, storeName: name,
      pointsUsed: 10, expiresAt: new Date(++tick), status: 'available', discountAmount: 200,
    } });
    await entry('grooming_coupon_redemption', -10, newCoupon.id);
    assert.equal(await current(), 0, 'a second coupon cannot use the same ten points');
    await assert.rejects(appendLinkedPointsLedger(tx, {
      customerId: id, storeKey: c.store.id, sourceType: 'grooming_coupon_redemption', pointsChange: -10,
    }, async () => assert.fail('must not issue another coupon')), InsufficientPointsError);
    assert.equal(await read(b.store.id), 1, 'a new-store debit does not release the older hold');
    assert.equal(await read(a.merchant.id), 3);

    await entry('manual_adjustment', -5, randomUUID(), a.store.id);
    await entry('manual_adjustment', -2, randomUUID());
    assert.equal(await read(b.merchant.id), 0, 'a second hold only consumes the one available point');
    await entry('manual_adjustment', 5, randomUUID(), a.store.id);
    await entry('manual_adjustment', 1, randomUUID(), b.store.id);
    await entry('manual_adjustment', 1, randomUUID(), c.store.id);
    assert.equal(await read(a.merchant.id), 3, 'an unknown debit never forgives an existing known deficit');
    assert.equal(await read(b.store.id), 1);
    assert.equal(await current(), 1);
    await tx.merchant.create({ data: { merchantId: c.store.slug, name: name + ' 編號衝突' } });
    assert.equal(await read(c.merchant.id), 0, 'two merchant codes normalize to the same slug');
    assert.equal(await read(a.merchant.id), 0, 'C debit became unassigned while A still had three points');
    assert.equal(await read(b.merchant.id), 1, 'later B points remain available');
    const capped = await tx.memberPointsLedger.create({ data: {
      customerId: another.id, sourceType: 'manual_adjustment', sourceRefId: randomUUID(),
      pointsChange: 10, balanceAfter: 4, createdAt: new Date(++tick),
    } });
    await recordStorePointsAttribution(tx, capped.id, b.store.id);
    assert.equal(await getStorePointsBalance(tx, another.id, b.store.id), 4, 'never exceed the overall balance');
    assert.equal((await tx.memberPointsLedger.aggregate({
      where: { customerId: id }, _sum: { pointsChange: true },
    }))._sum.pointsChange, total);
    throw rollback;
  }, { timeout: 20_000 }), error => error === rollback);
});
