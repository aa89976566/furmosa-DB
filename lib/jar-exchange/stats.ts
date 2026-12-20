import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { prisma } from '@/lib/prisma';
import {
  defaultTaipeiMonthRange,
  taipeiStartOfLastNDays,
  taipeiWeekRangeSunday,
} from '@/lib/taipei-date';

export async function getJarExchangeStatsForCustomer(
  customerId: string,
  binding?: { storeId: string | null; signupStore: string | null },
) {
  const [coupons, codesUsed, rewardsRedeemed, lastLedger, jarService, storePointsBalance] = await Promise.all([
    // Store coupons use a separate record from catalogue rewards. POS use does not issue another coupon.
    prisma.groomingCoupon.count({ where: { customerId, pointsUsed: { gt: 0 } } }),
    prisma.jarCode.count({
      where: { redeemedByCustomerId: customerId, status: 'used' },
    }),
    prisma.rewardRedemption.count({
      where: { customerId, couponStatus: { not: 'cancelled' } },
    }),
    prisma.memberPointsLedger.findFirst({
      where: { customerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { createdAt: true, balanceAfter: true },
    }),
    prisma.customerService.findUnique({
      where: { customerId_serviceType: { customerId, serviceType: 'jar_exchange' } },
    }),
    binding ? getStorePointsBalance(prisma, customerId, binding.storeId, binding.signupStore) : 0,
  ]);

  return {
    // The global ledger remains available for history, never for a store's redemption.
    storePointsBalance,
    pointsBalance: lastLedger?.balanceAfter ?? 0,
    codesRedeemed: codesUsed,
    rewardsRedeemed: rewardsRedeemed + coupons,
    lastActivityAt: lastLedger?.createdAt ?? null,
    jarServiceStatus: jarService?.serviceStatus ?? null,
  };
}

export async function getMonthJarExchangeKpis() {
  const { start: startOfMonth } = defaultTaipeiMonthRange();
  const startOfLast7Days = taipeiStartOfLastNDays(7);
  const { start: startOfWeek } = taipeiWeekRangeSunday();

  const [pointsIssued, groomingCost, pointsEarnedMembers, pointsRedeemedMembers, weekJarRedeemCount] =
    await Promise.all([
      prisma.memberPointsLedger.aggregate({
        _sum: { pointsChange: true },
        where: {
          createdAt: { gte: startOfMonth },
          sourceType: 'jar_code_redeem',
          pointsChange: { gt: 0 },
        },
      }),
      prisma.marketingCostRecord.aggregate({
        _sum: { amount: true },
        where: {
          bookedAt: { gte: startOfMonth },
          costCategory: 'jar_return_program',
          paymentStatus: { not: 'void' },
        },
      }),
      prisma.memberPointsLedger.groupBy({
        by: ['customerId'],
        where: {
          createdAt: { gte: startOfLast7Days },
          pointsChange: { gt: 0 },
        },
      }),
      prisma.memberPointsLedger.groupBy({
        by: ['customerId'],
        where: {
          createdAt: { gte: startOfLast7Days },
          pointsChange: { lt: 0 },
        },
      }),
      prisma.jarCode.count({
        where: {
          status: 'used',
          redeemedAt: { gte: startOfWeek },
        },
      }),
    ]);

  return {
    monthJarPointsIssued: Number(pointsIssued._sum.pointsChange ?? 0),
    monthGroomingCouponCost: Number(groomingCost._sum.amount ?? 0),
    weekJarPointsEarnedMemberCount: pointsEarnedMembers.length,
    weekJarPointsRedeemedMemberCount: pointsRedeemedMembers.length,
    weekJarRedeemCount,
  };
}
