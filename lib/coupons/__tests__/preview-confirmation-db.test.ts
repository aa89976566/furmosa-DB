import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const enabled = process.env.CI === 'true' && process.env.NODE_ENV === 'test' &&
  process.env.APP_ENV === 'test' && process.env.EXTERNAL_EFFECTS_MODE === 'disabled' &&
  process.env.RF_ISOLATED_COUPON_TEST === '1';

test('同一份 LINE 確認只能兌換一次，原店 POS 只核銷一次且不重扣點', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const { prisma } = await import('@/lib/prisma');
  const { couponRevision, redeemGroomingCouponForCustomer, confirmCouponRedemptionAtStore } =
    await import('@/lib/coupons/service');
  t.after(() => prisma.$disconnect());
  const key = randomUUID();
  const [home, other] = await Promise.all(['a', 'b'].map(id => prisma.store.create({
    data: { slug: id + key, name: 'CI 門市 ' + id, secretToken: 'ci-' + id + key },
  })));
  // 21 also proves a stale confirmation is rejected even with enough points for a second coupon.
  for (const balance of [11, 21]) {
    const member = await prisma.customer.create({ data: {
      customerId: 'ci-' + balance + key, name: 'CI 會員', storeId: home.slug, storeName: home.name,
    } });
    const opening = await prisma.memberPointsLedger.create({ data: {
      customerId: member.id, sourceType: 'manual_adjustment', pointsChange: balance, balanceAfter: balance,
      createdAt: new Date(Date.now() - 60_000),
    } });
    const revision = couponRevision(home.slug, opening.id);
    const issue = () => redeemGroomingCouponForCustomer(member.id, revision);
    const results = await Promise.all([issue(), issue()]);
    assert.equal(results.filter(r => r.ok).length, 1);
    assert.equal((await issue()).ok, false);
    const coupons = await prisma.groomingCoupon.findMany({ where: { customerId: member.id } });
    assert.equal(coupons.length, 1);
    const [coupon] = coupons;
    assert.deepEqual([coupon.storeId, coupon.discountAmount, coupon.pointsUsed], [home.slug, 200, 10]);
    const redeem = (slug: string) => confirmCouponRedemptionAtStore(coupon.couponCode, slug);
    assert.equal((await redeem(other.slug)).ok, false);
    const claims = await Promise.all([redeem(home.slug), redeem(home.slug)]);
    assert.equal(claims.filter(r => r.ok).length, 1);
    assert.equal((await redeem(home.slug)).ok, false);
    const updated = await prisma.groomingCoupon.findUniqueOrThrow({ where: { id: coupon.id } });
    assert.equal(updated.status, 'redeemed');
    assert.equal(updated.redeemedStore, home.name);
    const entries = await prisma.memberPointsLedger.findMany({
      where: { customerId: member.id, pointsChange: { lt: 0 } },
      select: { sourceRefId: true, pointsChange: true, balanceAfter: true },
    });
    assert.deepEqual(entries, [{ sourceRefId: coupon.id, pointsChange: -10, balanceAfter: balance - 10 }]);
  }
});
