import { prisma } from '@/lib/prisma';
import { syncCustomerServices } from '@/lib/jar-exchange/services';
import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { getJarExchangeStatsForCustomer } from '@/lib/jar-exchange/stats';
import { refillRewardOption } from '@/lib/coupons/store-discount';
import { CUSTOMER_OPEN_REFILL_STATUSES, hqOpenRefillStatus } from '@/lib/customers/customer-crm-labels';
import { orderReviewSelection } from '@/lib/refill/payment-review';
import { summarizeMemberPoints } from '@/lib/customers/member-points-summary';

export async function loadCustomerDetail(customerId: string) {
  await syncCustomerServices(prisma, customerId);

  // Avoid queuing all thirteen queries against the same small pool at once.
  const [customer, issuedJars, recentAppointments] = await Promise.all([
    prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        services: { orderBy: { serviceType: 'asc' } },
        orders: {
          orderBy: { orderedAt: 'desc' },
          take: 8,
          select: {
            id: true,
            orderNumber: true,
            source: true,
            status: true,
            total: true,
            orderedAt: true,
          },
        },
        subscriptions: {
          select: {
            id: true,
            subscriptionNo: true,
            status: true,
            plan: { select: { name: true } },
          },
          orderBy: [{ status: 'asc' }, { startDate: 'desc' }],
          take: 5,
        },
        _count: {
          select: {
            orders: true,
            subscriptions: true,
            pointsLedger: true,
            rewardRedemptions: true,
            jarCodesRedeemed: true,
          },
        },
      },
    }),
    prisma.jarCode.findMany({
      where: {
        redeemedByCustomerId: customerId,
        status: 'issued',
      },
      orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
      take: 20,
      select: {
        id: true,
        code: true,
        status: true,
        issuedAt: true,
        createdAt: true,
        issuedMerchant: { select: { id: true, name: true } },
        lockedByRefillOrderId: true,
      },
    }),
    prisma.appointment.findMany({
      where: { customerId },
      orderBy: { startsAt: 'desc' },
      take: 5,
      select: {
        id: true,
        startsAt: true,
        endsAt: true,
        status: true,
        serviceName: true,
        petName: true,
        merchant: { select: { id: true, name: true } },
      },
    }),
  ]);
  if (!customer) return null;

  const [openRefillOrders, recentRefillDeliveries, recentPointsLedger] = await Promise.all([
    prisma.refillOrder.findMany({
      where: {
        customerId,
        status: { in: [...CUSTOMER_OPEN_REFILL_STATUSES] },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        orderType: true,
        status: true,
        paidAt: true,
        merchantId: true,
        ...orderReviewSelection,
        baseAmount: true,
        extraAmount: true,
        totalAmount: true,
        createdAt: true,
        oldContainerSerial: true,
        newContainerSerial: true,
        missingContainerNote: true,
        deliveryMode: true,
        merchant: { select: { id: true, name: true } },
        appointment: {
          select: {
            id: true,
            startsAt: true,
            serviceName: true,
            petName: true,
          },
        },
        product: { select: { id: true, name: true } },
        requestedFlavour: { select: { name: true } },
        payments: {
          orderBy: { createdAt: 'desc' },
          select: {
            callbackPayload: true,
            id: true,
            purpose: true,
            amount: true,
            status: true,
            paidAt: true,
            merchantTradeNo: true,
          },
        },
      },
    }),
    prisma.refillOrder.findMany({
      where: { customerId, status: 'completed' },
      orderBy: [{ completedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
      take: 3,
      select: {
        id: true,
        completedAt: true,
        merchant: { select: { name: true } },
        requestedFlavour: { select: { id: true, name: true } },
        deliveredFlavour: { select: { id: true, name: true, weightGrams: true } },
        deliveredQuantity: true,
      },
    }),
    prisma.memberPointsLedger.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        pointsChange: true,
        balanceAfter: true,
        sourceType: true,
        sourceRefId: true,
        note: true,
        createdAt: true,
      },
    }),
  ]);
  const [draftOrderCount, earnedPointsAggregate, redeemedPointsAggregate] = await Promise.all([
    prisma.order.count({
      where: { customerId, status: 'draft' },
    }),
    prisma.memberPointsLedger.aggregate({
      where: { customerId, pointsChange: { gt: 0 } },
      _sum: { pointsChange: true },
    }),
    prisma.memberPointsLedger.aggregate({
      where: {
        customerId,
        sourceType: { in: ['reward_redemption', 'grooming_coupon_redemption'] },
        pointsChange: { lt: 0 },
      },
      _sum: { pointsChange: true },
    }),
  ]);
  const [recentRedeemedCodes, usedCodeCount, availableCouponCount, recentGroomingCoupons] = await Promise.all([
    prisma.jarCode.findMany({
      where: { redeemedByCustomerId: customerId, status: 'used' },
      orderBy: { redeemedAt: 'desc' },
      take: 10,
      select: {
        id: true,
        code: true,
        pointValue: true,
        batchNo: true,
        redeemedAt: true,
      },
    }),
    prisma.jarCode.count({
      where: { redeemedByCustomerId: customerId, status: 'used' },
    }),
    prisma.groomingCoupon.count({
      where: { customerId, status: 'available', expiresAt: { gte: new Date() } },
    }),
    prisma.groomingCoupon.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        couponCode: true,
        discountAmount: true,
        pointsUsed: true,
        status: true,
        createdAt: true,
        expiresAt: true,
        redeemedAt: true,
        redeemedStore: true,
      },
    }),
  ]);

  const hasJar = customer.services.some(
    (s) => s.serviceType === 'jar_exchange' && s.serviceStatus === 'active',
  );

  const jarPromise = hasJar
    ? Promise.all([
        getJarExchangeStatsForCustomer(customer.id, customer),
        prisma.rewardRedemption.findMany({
          where: { customerId: customer.id },
          include: {
            reward: {
              select: {
                rewardName: true,
                couponFaceValue: true,
                pointsRequired: true,
              },
            },
          },
          orderBy: { issuedAt: 'desc' },
          take: 5,
        }),
        prisma.rewardCatalog.findMany({
          where: {
            activeStatus: 'active',
            AND: [
              { OR: [{ startAt: null }, { startAt: { lte: new Date() } }] },
              { OR: [{ endAt: null }, { endAt: { gte: new Date() } }] },
            ],
          },
          orderBy: [{ sortOrder: 'asc' }, { pointsRequired: 'asc' }],
          select: {
            id: true,
            rewardName: true,
            rewardType: true,
            pointsRequired: true,
            couponFaceValue: true,
          },
        }),
      ])
    : null;

  const jar = jarPromise
    ? {
        stats: (await jarPromise)[0],
        redemptions: (await jarPromise)[1],
        rewardOptions: (await jarPromise)[2].map(refillRewardOption),
        ledgerCount: customer._count.pointsLedger,
        redemptionCount: (await jarPromise)[0].rewardsRedeemed,
        jarCodesCount: customer._count.jarCodesRedeemed,
      }
    : null;

  // Keep the all-store ledger intact for history, even if the service is inactive.
  const pointsBalance = jar?.stats.storePointsBalance ?? (recentPointsLedger.length
    ? await getStorePointsBalance(prisma, customer.id, customer.storeId, customer.signupStore)
    : 0);

  const pointsTotals = summarizeMemberPoints({
    earnedPointsChange: earnedPointsAggregate._sum.pointsChange,
    redeemedPointsChange: redeemedPointsAggregate._sum.pointsChange,
  });

  return {
    customer,
    hasJar,
    jar,
    issuedJars,
    recentAppointments,
    // POS 可能剛好在兩次查詢之間完成交付，同筆訂單以已交付為準。
    openRefillOrders: openRefillOrders
      .filter(order => !recentRefillDeliveries.some(row => row.id === order.id))
      .map(order => {
        const { payments, auditLogs: _evidence, ...row } = order;
        return {
          ...row,
          statusLabel: hqOpenRefillStatus(order),
          // Resolve the status server-side. Never send provider payloads or review logs to the UI.
          payments: payments.slice(0, 3).map(({ callbackPayload: _payload, ...payment }) => payment),
        };
      }),
    recentRefillDeliveries,
    recentPointsLedger,
    pointsBalance,
    draftOrderCount,
    pointsTotals,
    recentRedeemedCodes,
    usedCodeCount,
    availableCouponCount,
    recentGroomingCoupons,
  };
}

export type CustomerDetailData = NonNullable<Awaited<ReturnType<typeof loadCustomerDetail>>>;
