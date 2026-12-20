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
  const { recordStorePointsAttribution } = await import('@/lib/jar-exchange/store-points');
  const { couponOfferRevision, redeemGroomingCouponForCustomer, confirmCouponRedemptionAtStore,
    getStoreRedemptionReport, listStoreRedemptionDetails, verifyCouponAtStore } =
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
    await recordStorePointsAttribution(prisma, opening.id, home.id);
    const revision = couponOfferRevision({ ...home, revisionKey: home.slug }, opening.id);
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
  // Existing tickets are fixtures, not a change to issuance or settlement policy.
  const owner = await prisma.customer.create({ data: {
    customerId: 'legacy-' + key, name: '合成會員', storeId: home.slug, storeName: home.name,
  } });
  const now = new Date('2032-01-31T15:59:59Z');
  const expiresAt = new Date('2032-02-01T00:00:00Z');
  const ticket = (discountAmount: number, when = expiresAt) => prisma.groomingCoupon.create({ data: {
    customerId: owner.id, couponCode: 'CI-' + randomUUID().toUpperCase(),
    storeId: home.slug, storeName: home.name, discountAmount, type: 'grooming_' + discountAmount,
    pointsUsed: 10, expiresAt: when,
  } });
  const expired = await ticket(200, new Date(now.getTime() - 1));
  assert.equal((await verifyCouponAtStore(expired.couponCode, other.slug, now)).ok, false);
  assert.equal((await prisma.groomingCoupon.findUniqueOrThrow({ where: { id: expired.id } })).status, 'available');
  assert.equal((await confirmCouponRedemptionAtStore(expired.couponCode, home.slug, 'POS', now)).ok, false);
  const receipts: [string, number][] = [];
  for (const amount of [200, 250]) {
    const row = await ticket(amount);
    const code = row.couponCode;
    const different = await verifyCouponAtStore(code, other.slug, now);
    assert.ok(!different.ok && !different.coupon);
    const checked = await verifyCouponAtStore(code, home.slug, now);
    assert.ok(checked.ok && checked.coupon.discountAmount === amount);
    const claim = (expected = amount) => confirmCouponRedemptionAtStore(code, home.slug, 'POS', now, expected);
    assert.equal((await claim(amount === 250 ? 200 : 250)).ok, false);
    const attempts = await Promise.all([claim(), claim()]);
    const success = attempts.filter(x => x.ok);
    assert.equal(success.length, 1);
    assert.equal(success[0].coupon.discountAmount, amount);
    assert.equal((await claim()).ok, false);
    receipts.push([code, amount]);
  }
  assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: owner.id } }), 0);
  const period = { storeId: home.slug, redeemedFrom: now, redeemedTo: now };
  const details = await listStoreRedemptionDetails(period);
  assert.deepEqual(details.map(d => [d.couponCode, d.discountAmount]).sort(), receipts.sort());
  const report = await getStoreRedemptionReport(period);
  assert.deepEqual(report.map(r => [r.storeId, r.redeemedCount, r.totalPayable]), [[home.slug, 2, 450]]);
  assert.deepEqual(await getStoreRedemptionReport({ ...period, storeId: other.slug }), []);
  assert.deepEqual(await listStoreRedemptionDetails({ storeId: home.slug, redeemedFrom: new Date(now.getTime() + 1000) }), []);
});
