import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const enabled = process.env.CI === 'true' && process.env.NODE_ENV === 'test' &&
  process.env.APP_ENV === 'test' && process.env.EXTERNAL_EFFECTS_MODE === 'disabled' &&
  process.env.RF_ISOLATED_COUPON_TEST === '1';

test('新券的原店識別與扣點保護', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const { prisma } = await import('@/lib/prisma');
  const { couponRevision, redeemGroomingCouponForCustomer, confirmCouponRedemptionAtStore,
    verifyCouponAtStore } =
    await import('@/lib/coupons/service');
  t.after(() => prisma.$disconnect());
  const key = randomUUID();
  const { resolveCouponStoreForMerchant } = await import('@/lib/coupons/merchant-store-access');
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');
  const { loadStoreLedger } = await import('@/lib/pos/load-store-ledger');
  const [a, b] = await Promise.all(['A', 'B'].map(async name => {
    const m = await prisma.merchant.create({
      data: { merchantId: 'CI-' + name + '-' + key, name: 'CI 同名核銷店', status: 'active' },
    });
    const store = await prisma.store.create({
      data: { slug: merchantToStoreSlug(m.merchantId), name: m.name, secretToken: 'ci-' + name + key },
    });
    const pos = await resolveCouponStoreForMerchant(m.id);
    assert.ok(pos && pos.storeSlug === store.slug);
    return { m, store, pos };
  }));
  let expectedOffset = 0;
  const cases: [string, string, string?, boolean?][] = [
    ['Store.slug', a.store.slug], ['Store.id', a.store.id],
    ['Merchant.id', a.m.id], ['Merchant.merchantId', a.m.merchantId],
    ['雙欄同店', a.store.id, a.m.id],
    ['雙欄異店', a.store.slug, b.store.id, true],
    ['單欄無效', a.m.id, 'ci-unknown-' + key, true],
    ['unknown', 'ci-unknown-' + key, undefined, true],
  ];
  for (const [label, raw, secondary, blocked] of cases) {
    await t.test('同一間店的發券、核銷與月結 ' + label, async () => {
      const member = await prisma.customer.create({ data: {
        customerId: 'ci-' + key + label, name: 'CI 合成會員', storeId: raw, signupStore: secondary, storeName: '舊店名',
      } });
      const opening = await prisma.memberPointsLedger.create({ data: {
        customerId: member.id, sourceType: 'manual_adjustment', balanceAfter: 10, pointsChange: 10,
        createdAt: new Date(Date.now() - 60000),
      } });
      const revision = couponRevision(raw, opening.id);
      const result = await redeemGroomingCouponForCustomer(member.id, revision);
      const debit = await prisma.memberPointsLedger.count({ where: { customerId: member.id, pointsChange: -10 } });
      const tickets = await prisma.groomingCoupon.findMany({ where: { customerId: member.id } });
      if (blocked) {
        assert.deepEqual([result.ok, debit, tickets.length], [false, 0, 0]);
        return;
      }
      assert.ok(result.ok);
      assert.deepEqual([debit, tickets.length, result.coupon.storeId], [1, 1, a.store.slug]);
      assert.equal(result.coupon.storeName, a.store.name);
      const code = result.coupon.couponCode;
      assert.equal((await verifyCouponAtStore(code, b.pos.storeSlug)).ok, false);
      assert.equal((await verifyCouponAtStore(code, a.pos.storeSlug)).ok, true);
      const stamp = new Date(Date.now() + expectedOffset++ * 60_000);
      const claim = () => confirmCouponRedemptionAtStore(code, a.pos.storeSlug, 'POS', stamp);
      const attempts = await Promise.all([claim(), claim()]);
      assert.equal(attempts.filter(x => x.ok).length, 1);
      const summary = async (m: typeof a.m) => (await loadStoreLedger(
        { merchantId: m.id, periodStart: stamp, periodEnd: stamp }, Promise.resolve(m),
      )).summary.couponSubsidy;
      assert.deepEqual([await summary(a.m), await summary(a.m), await summary(b.m)], [200, 200, 0]);
      const after = await prisma.customer.findUniqueOrThrow({ where: { id: member.id } });
      assert.equal(after.storeId, raw);
    });
  }
  await t.test('會員綁定改變，舊確認不能向另一家店發券', async () => {
    const member = await prisma.customer.create({ data: {
      customerId: 'stale-' + key, name: 'CI 會員', signupStore: a.store.slug, storeName: a.store.name,
    } });
    const opening = await prisma.memberPointsLedger.create({ data: {
      customerId: member.id, sourceType: 'manual_adjustment', balanceAfter: 10, pointsChange: 10,
    } });
    const old = couponRevision(a.store.slug, opening.id);
    await prisma.customer.update({ where: { id: member.id }, data: { signupStore: b.store.slug } });
    assert.equal((await redeemGroomingCouponForCustomer(member.id, old)).ok, false);
    assert.equal(await prisma.groomingCoupon.count({ where: { customerId: member.id } }), 0);
    assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: member.id } }), 1);
  });
});
