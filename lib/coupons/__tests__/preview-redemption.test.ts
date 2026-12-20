import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import type { GroomingCoupon, MemberPointsLedger } from '@prisma/client';
import { refillRewardOption } from '../store-discount';

test('both member menus show the issued value, leaving unrelated and historical records alone', () => {
  const old = { rewardName: '洗澡折 250', couponFaceValue: 250, pointsRequired: 10, rewardType: 'grooming_coupon' };
  const option = refillRewardOption(old);
  assert.equal(option.couponFaceValue, 200);
  assert.equal(option.rewardName, 'NT$200 店家折價券（限綁定店家）');
  assert.equal(old.couponFaceValue, 250);
  assert.equal(refillRewardOption({ ...old, pointsRequired: 8 }).couponFaceValue, 250);
  assert.equal(refillRewardOption({ ...old, rewardType: 'gift' }).couponFaceValue, 250);
});

test('10 points issue one NT$200 coupon in the transaction, redeemable once at the bound POS', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const home = { slug: 'shop-a', name: '好好寵物美容' };
  const other = { slug: 'shop-b', name: '另一間店' };
  const customer = { id: 'member', name: '測試會員', storeId: home.slug, storeName: home.name };
  const charges: MemberPointsLedger[] = [];
  const coupons: GroomingCoupon[] = [];
  let bound = false;
  let startingPoints = 10;
  let localPoints = 10;
  let pointsLocked = false;
  let codeChecks = 0;
  let claims = 0;
  let inTransaction = false;
  const findFirst = async ({ where }: { where: { customerId: string } }) => {
    assert.equal(where.customerId, customer.id);
    return charges.at(-1) ?? { balanceAfter: startingPoints };
  };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      assert.ok(inTransaction);
      if (sql.join('').includes('FROM "Customer"')) return [{ id: customer.id }];
      if (sql.join('').includes('pg_advisory_xact_lock')) {
        pointsLocked = true;
        return [];
      }
      assert.match(sql.join(''), /AS "pointsBalance"/);
      assert.ok(pointsLocked, '本店可用餘額須在點數鎖內核對');
      return [{ pointsBalance: localPoints + charges.reduce((sum, item) => sum + item.pointsChange, 0) }];
    },
    customer: { findUnique: async () => bound ? customer : { ...customer, storeId: null, storeName: null } },
    merchant: { findMany: async () => [] },
    store: { findMany: async () => [{ id: 'home', ...home }] },
    customerService: { findUnique: async () => ({ serviceStatus: 'active' }) },
    memberPointsLedger: {
      findFirst,
      create: async ({ data }: { data: MemberPointsLedger }) => {
        charges.push(data);
        return data;
      },
    },
    groomingCoupon: {
      findUnique: async ({ where }: { where: { couponCode: string } }) => {
        assert.ok(inTransaction);
        assert.match(where.couponCode, /^FURMOSA-\d{4}$/);
        // A collision must retry on the same connection.
        return ++codeChecks === 1 ? { id: 'occupied' } : null;
      },
      create: async ({ data }: { data: GroomingCoupon }) => {
        const row = { ...data, id: 'coupon', createdAt: new Date(), redeemedAt: null };
        coupons.push(row);
        return { ...row };
      },
    },
  };
  const lookup = async ({ where }: { where: { couponCode: string } }) => {
    assert.ok(!inTransaction, 'coupon generation must not borrow a second connection');
    const row = coupons.find(c => c.couponCode === where.couponCode);
    return row && { ...row, customer };
  };
  const prisma = {
    jarCode: { count: async () => 1 },
    customerService: tx.customerService,
    rewardRedemption: { count: async () => 0 },
    customer: { findUnique: async () => bound ? customer : { ...customer, storeId: null, storeName: null } },
    memberPointsLedger: { findFirst },
    $transaction: async (run: (client: typeof tx) => Promise<unknown>) => {
      inTransaction = true;
      try { return await run(tx); } finally { inTransaction = false; pointsLocked = false; }
    },
    groomingCoupon: {
      count: async ({ where }: { where: { customerId: string; pointsUsed: { gt: number } } }) =>
        coupons.filter(c => c.customerId === where.customerId && c.pointsUsed > where.pointsUsed.gt).length,
      findUnique: lookup,
      findUniqueOrThrow: lookup,
      updateMany: async ({ where, data }: {
        where: Pick<GroomingCoupon, 'couponCode' | 'storeId' | 'status'> & { expiresAt: { gte: Date } };
        data: Partial<GroomingCoupon>;
      }) => {
        const row = coupons.find(c => c.couponCode === where.couponCode &&
          c.storeId === where.storeId && c.status === where.status && c.expiresAt >= where.expiresAt.gte);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        claims++;
        return { count: 1 };
      },
    },
  };
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === '@/lib/stores/partner-stores') return {
      resolvePartnerStoreBySlug: async (id: string) => [home, other].find(store => store.slug === id),
    };
    return original(request, ...args);
  });
  const service = createRequire(import.meta.url)('../service') as typeof import('../service');
  const { getJarExchangeStatsForCustomer } = createRequire(import.meta.url)('../../jar-exchange/stats') as typeof import('../../jar-exchange/stats');
  mock.mock.restore();

  const issue = () => service.redeemGroomingCouponForCustomer(customer.id);
  const missing = await issue();
  assert.ok(!missing.ok);
  assert.match(missing.error, /未綁定/);
  bound = true;
  startingPoints = localPoints = 9;
  const short = await issue();
  assert.ok(!short.ok);
  assert.match(short.error, /點數不足/);
  assert.equal(coupons.length, 0);
  assert.equal(charges.length, 0);

  startingPoints = 19;
  const mixed = await issue();
  assert.ok(!mixed.ok && /點數不足/.test(mixed.error));
  assert.deepEqual([charges.length, coupons.length, codeChecks], [0, 0, 0]);

  startingPoints = localPoints = 10;
  const issued = await issue();
  assert.ok(issued.ok);
  assert.equal(codeChecks, 2);
  assert.equal(issued.pointsSpent, 10);
  assert.equal(issued.balanceAfter, 0);
  assert.equal(issued.coupon.discountAmount, 200);
  assert.equal(issued.coupon.storeId, home.slug);
  assert.equal(issued.coupon.status, 'available');
  assert.equal((await getJarExchangeStatsForCustomer(customer.id)).rewardsRedeemed, 1);
  assert.equal((await issue()).ok, false);
  assert.equal(coupons.length, 1);
  const code = issued.coupon.couponCode;
  const confirm = (store: string) => service.confirmCouponRedemptionAtStore(code, store, 'test-pos');
  const wrongStore = await confirm(other.slug);
  assert.ok(!wrongStore.ok);
  assert.match(wrongStore.error, /不可於本店使用/);
  assert.equal(claims, 0);
  assert.ok((await service.verifyCouponAtStore(code, home.slug)).ok);

  const attempts = await Promise.all([confirm(home.slug), confirm(home.slug)]);
  assert.equal(attempts.filter(result => result.ok).length, 1);
  const repeat = await confirm(home.slug);
  assert.ok(!repeat.ok);
  assert.match(repeat.error, /已使用/);
  assert.equal(claims, 1);
  assert.equal(coupons[0].status, 'redeemed');
  assert.equal(coupons[0].redeemedStore, home.name);
  assert.equal(coupons[0].redeemedBy, 'test-pos');
  assert.equal(charges.length, 1);
  assert.equal(charges[0].sourceRefId, issued.coupon.id);
  assert.equal(charges[0].sourceType, 'grooming_coupon_redemption');
  assert.equal(charges[0].pointsChange, -10);
  const after = await getJarExchangeStatsForCustomer(customer.id);
  assert.equal(after.rewardsRedeemed, 1);
  assert.equal(after.pointsBalance, 0);
});
