import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { redeemRewardForCustomer } from '@/lib/jar-exchange/redeem-reward';
import { appendPointsLedger, getPointsBalance, getPointsSnapshot } from '@/lib/jar-exchange/points';
import { claimLineRewardDecision, makeLineRewardReview } from '@/lib/jar-exchange/line-reward-review';
import { redeemGroomingCouponForCustomer } from '@/lib/coupons/service';
import { syncCustomerServices, ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { generateJarCode, isValidJarCodeFormat, JAR_CODE_LENGTH } from '@/lib/jar-exchange/codes';
import { voidAvailableJarCode } from '@/lib/jar-exchange/code-management';
import { protectCustomerHistory } from '@/lib/customers/protect-customer-history';

// Never fall back to runtime or production-looking database settings. This
// suite creates and deletes business records, so it may only run when an
// explicitly named, loopback test database is supplied.
const configuredTestDatabaseUrl = process.env.JAR_EXCHANGE_TEST_DATABASE_URL?.trim();
let testDatabaseUrl: string | undefined;
if (configuredTestDatabaseUrl) {
  try {
    const parsed = new URL(configuredTestDatabaseUrl);
    const databaseName = parsed.pathname.replace(/^\//, '').split('?')[0];
    const loopback = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
    const testDatabaseName = /^(ci|furmosa_test|jar_exchange_test)$/.test(databaseName);
    if (loopback && testDatabaseName) testDatabaseUrl = configuredTestDatabaseUrl;
  } catch {
    // Invalid or non-isolated URLs leave the suite skipped.
  }
}

describe('jar exchange', { skip: !testDatabaseUrl }, () => {
  let prisma: PrismaClient;
  let customerId: string;
  let rewardId: string;
  let merchantId: string;
  let codeA: string;
  let codeB: string;
  let codeC: string;
  let codeD: string;

  before(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDatabaseUrl! } },
    });
    const c = await prisma.customer.create({
      data: {
        customerId: `TEST-JAR-${Date.now()}`,
        name: '換罐測試會員',
        type: 'individual',
      },
    });
    customerId = c.id;
    await syncCustomerServices(prisma, customerId);
    await ensureJarExchangeService(prisma, customerId);

    const sub = await prisma.customerService.findMany({ where: { customerId } });
    assert.ok(sub.some((s) => s.serviceType === 'personal'));
    assert.ok(sub.some((s) => s.serviceType === 'jar_exchange'));

    codeA = generateJarCode();
    codeB = generateJarCode();
    codeC = generateJarCode();
    codeD = generateJarCode();
    assert.ok(isValidJarCodeFormat(codeA));
    assert.equal(codeA.length, JAR_CODE_LENGTH);
    await prisma.jarCode.createMany({
      data: [
        { code: codeA, pointValue: 1, status: 'unused' },
        { code: codeB, pointValue: 1, status: 'unused' },
        { code: codeC, pointValue: 1, status: 'unused' },
        { code: codeD, pointValue: 1, status: 'unused' },
      ],
    });

    const merchant = await prisma.merchant.create({
      data: {
        merchantId: `TEST-JAR-STORE-${c.id}`,
        name: '換罐測試店家',
        type: 'consignment',
        commissionRate: 0.3,
        status: 'active',
      },
    });
    merchantId = merchant.id;

    const reward = await prisma.rewardCatalog.create({
      data: {
        rewardCode: `JAR-RWD-T-${Date.now()}`,
        rewardName: '測試美容券',
        pointsRequired: 2,
        couponFaceValue: 100,
        internalCost: 80,
        activeStatus: 'active',
      },
    });
    rewardId = reward.id;
  });

  after(async () => {
    await prisma.marketingCostRecord.deleteMany({ where: { customerId } });
    await prisma.rewardRedemption.deleteMany({ where: { customerId } });
    await prisma.memberPointsLedger.deleteMany({ where: { customerId } });
    await prisma.jarCode.deleteMany({ where: { code: { in: [codeA, codeB, codeC, codeD] } } });
    await prisma.customerService.deleteMany({ where: { customerId } });
    await prisma.rewardCatalog.delete({ where: { id: rewardId } }).catch(() => {});
    await prisma.customer.delete({ where: { id: customerId } }).catch(() => {});
    await prisma.merchant.delete({ where: { id: merchantId } });
    await prisma.$disconnect();
  });

  it('rejects duplicate jar code redeem', async () => {
    const unattributed = await redeemJarCode(customerId, codeA);
    assert.deepEqual(unattributed, {
      ok: false,
      status: 409,
      error: '請先補上合作店家，再輸入序號。',
    });
    const unclaimed = await prisma.jarCode.findUniqueOrThrow({ where: { code: codeA } });
    assert.equal(unclaimed.status, 'unused');
    assert.equal(await getPointsBalance(prisma, customerId), 0);

    await prisma.customer.update({ where: { id: customerId }, data: { signupStore: merchantId } });
    const first = await redeemJarCode(customerId, codeA);
    assert.equal(first.ok, true);
    const claimed = await prisma.jarCode.findUniqueOrThrow({ where: { code: codeA } });
    assert.equal(claimed.returnedMerchantId, merchantId);
    const dup = await redeemJarCode(customerId, codeA);
    assert.equal(dup.ok, false);
  });

  it('redeems reward only with enough points and books cost', async () => {
    const balanceAfterOne = await getPointsBalance(prisma, customerId);
    assert.equal(balanceAfterOne, 1);

    const fail = await redeemRewardForCustomer(customerId, rewardId);
    assert.equal(fail.ok, false);

    const second = await redeemJarCode(customerId, codeB);
    assert.equal(second.ok, true);
    assert.equal(await getPointsBalance(prisma, customerId), 2);

    const ok = await redeemRewardForCustomer(customerId, rewardId);
    assert.equal(ok.ok, true);
    assert.equal(await getPointsBalance(prisma, customerId), 0);

    const cost = await prisma.marketingCostRecord.findFirst({
      where: { customerId, costCategory: 'jar_return_program' },
    });
    assert.ok(cost);
    assert.equal(cost!.amount, 80);
  });

  it('serializes concurrent redemptions for the same member', async () => {
    const [first, second] = await Promise.all([
      redeemJarCode(customerId, codeC),
      redeemJarCode(customerId, codeD),
    ]);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(await getPointsBalance(prisma, customerId), 2);
  });

  it('cannot void a redeemed code or remove its points', async () => {
    const row = await prisma.jarCode.findUniqueOrThrow({ where: { code: codeA } });
    const before = await prisma.memberPointsLedger.count({ where: { sourceRefId: row.id } });
    await assert.rejects(prisma.$transaction(tx => voidAvailableJarCode(tx, { id: row.id, actorId: 'ci', reason: '測試作廢' })));
    assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { id: row.id } })).status, 'used');
    assert.equal(await prisma.memberPointsLedger.count({ where: { sourceRefId: row.id } }), before);
  });

  it('blocks deleting a customer with jar and points history without resetting their serial', async () => {
    await assert.rejects(prisma.$transaction(tx => protectCustomerHistory(tx, customerId)), /請保留會員/);
    assert.ok(await prisma.customer.findUnique({ where: { id: customerId } }));
    assert.equal((await prisma.jarCode.findUniqueOrThrow({ where: { code: codeA } })).status, 'used');
  });

  it('allows deleting an empty customer using the mapped PostgreSQL table lock', async () => {
    const customer = await prisma.customer.create({ data: { customerId: `TEST-EMPTY-${Date.now()}`, name: '可刪除測試會員' } });
    try {
      await prisma.$transaction(async tx => {
        await protectCustomerHistory(tx, customer.id);
        await tx.customer.delete({ where: { id: customer.id } });
      });
      assert.equal(await prisma.customer.findUnique({ where: { id: customer.id } }), null);
    } finally {
      await prisma.customer.deleteMany({ where: { id: customer.id } });
    }
  });

  it('accepts one LINE decision per review, even on parallel requests', {
    // The service uses the app client. Both clients must point at the same isolated database.
    skip: !testDatabaseUrl || process.env.DATABASE_URL !== testDatabaseUrl,
  }, async () => {
    const storeName = '換罐測試店家';
    const { id } = await prisma.customer.create({
      data: { customerId: 'TEST-LINE-REVIEW-' + Date.now(), name: '測試換罐', storeId: merchantId, storeName },
    });
    try {
      await prisma.$transaction(tx => appendPointsLedger(tx, {
        customerId: id, sourceType: 'manual_adjustment', pointsChange: 13,
      }));
      const snapshot = await getPointsSnapshot(prisma, id);
      const review = () => ({
        ...makeLineRewardReview(id, snapshot, 'store-coupon'),
        storeId: merchantId, storeName, discountAmount: 200,
      });
      const cancelled = review();
      assert.ok(await claimLineRewardDecision(prisma, id, cancelled.tag, 'cancel'));
      assert.equal((await redeemGroomingCouponForCustomer(id, cancelled)).ok, false);
      assert.equal(await getPointsBalance(prisma, id), 13);

      const next = review();
      const parallel = await Promise.all([next, next].map(r => redeemGroomingCouponForCustomer(id, r)));
      assert.equal(parallel.filter(result => result.ok).length, 1);
      assert.equal(await getPointsBalance(prisma, id), 3);
      assert.equal(await prisma.groomingCoupon.count({ where: { customerId: id, discountAmount: 200 } }), 1);
      assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: id, pointsChange: -10 } }), 1);
      assert.equal(await claimLineRewardDecision(prisma, id, next.tag, 'cancel'), false);
    } finally {
      await prisma.refillAuditLog.deleteMany({ where: { actorId: id, actorType: 'customer', action: { startsWith: 'line_reward_' } } });
      await prisma.groomingCoupon.deleteMany({ where: { customerId: id } });
      await prisma.memberPointsLedger.deleteMany({ where: { customerId: id } });
      await prisma.customerService.deleteMany({ where: { customerId: id } });
      await prisma.customer.delete({ where: { id } });
    }
  });

  it('a concurrent claim and void have only one winner', async () => {
    const row = await prisma.jarCode.create({ data: { code: generateJarCode(), status: 'unused' } });
    try {
      const [claim, voided] = await Promise.allSettled([
        prisma.jarCode.updateMany({ where: { id: row.id, status: 'unused' }, data: { status: 'used', redeemedAt: new Date(), redeemedByCustomerId: customerId } }),
        prisma.$transaction(tx => voidAvailableJarCode(tx, { id: row.id, actorId: 'ci', reason: '並行測試' })),
      ]);
      assert.equal(claim.status, 'fulfilled');
      const claimCount = claim.status === 'fulfilled' ? claim.value.count : 0;
      assert.equal(claimCount + (voided.status === 'fulfilled' ? 1 : 0), 1);
      const final = await prisma.jarCode.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(final.status, claimCount === 1 ? 'used' : 'expired');
      assert.equal(await prisma.statusAuditLog.count({ where: { entityType: 'jar_code', entityId: row.id } }), claimCount === 1 ? 0 : 1);
    } finally {
      await prisma.statusAuditLog.deleteMany({ where: { entityType: 'jar_code', entityId: row.id } });
      await prisma.jarCode.delete({ where: { id: row.id } });
    }
  });
});
