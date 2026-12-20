import { Prisma } from '@prisma/client';
import { storePointsSql } from '@/lib/jar-exchange/store-points';
import { prisma } from '@/lib/prisma';
import { refillRewardOption } from '@/lib/coupons/store-discount';
import { JarShell } from '@/components/jar-exchange/jar-shell';
import { JarExchangeAddMemberPanel } from '@/components/jar-exchange/add-member-panel';
import {
  JarMemberWorkspace,
  type JarMemberWorkspaceRow,
  type JarMessageLogRow,
} from '@/components/jar-exchange/jar-member-workspace';
import { resolveSignupStoreLabel } from '@/lib/line/line-copy';
import {
  isTestJarMember,
  JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY,
  JAR_LINE_CAMPAIGN_RUN_ENTITY,
} from '@/lib/jar-exchange/member-campaign';

export const dynamic = 'force-dynamic';

export default async function JarExchangeMembersPage() {
  const [customers, rewards, campaignLogs] = await Promise.all([
    prisma.customer.findMany({
      where: { services: { some: { serviceType: 'jar_exchange' } } },
      include: {
        services: { where: { serviceType: 'jar_exchange' }, take: 1 },
        _count: {
          select: {
            jarCodesRedeemed: { where: { status: 'used' } },
            rewardRedemptions: { where: { couponStatus: { not: 'cancelled' } } },
            groomingCoupons: { where: { pointsUsed: { gt: 0 } } },
          },
        },
      },
      orderBy: { name: 'asc' },
      take: 500,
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
    prisma.statusAuditLog.findMany({
      where: { entityType: JAR_LINE_CAMPAIGN_RUN_ENTITY },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);

  const customerIds = customers.map((customer) => customer.id);
  const lineUserIds = customers.flatMap((customer) => customer.lineUserId ? [customer.lineUserId] : []);
  const [reminderLogs, balances] = await Promise.all([
    prisma.statusAuditLog.findMany({
        where: {
          newStatus: 'sent',
          OR: [
            { entityType: JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY, entityId: { in: customerIds } },
            { entityType: 'jar-return-reminder-2026-08-28', entityId: { in: lineUserIds } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: { entityType: true, entityId: true, createdAt: true },
    }),
    // One batch for the displayed members. Read the label and spendable balance
    // from the same binding, even if a member changes stores during the request.
    customerIds.length ? prisma.$queryRaw<{
      id: string; storeId: string | null; signupStore: string | null; storeName: string | null;
      pointsBalance: number; lastExchangeAt: Date | null;
    }[]>`
      SELECT c.id, c.store_id AS "storeId", c.signup_store AS "signupStore", c.store_name AS "storeName",
             ${storePointsSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`)} AS "pointsBalance",
             (SELECT max(l.created_at) FROM member_points_ledger l
              WHERE l.customer_id = c.id AND l.source_type IN ('jar_code_redeem', 'refill_completed')) AS "lastExchangeAt"
      FROM "Customer" c WHERE c.id IN (${Prisma.join(customerIds)})
    ` : [],
  ]);

  const customerIdByLineUserId = new Map(
    customers.flatMap((customer) => customer.lineUserId ? [[customer.lineUserId, customer.id] as const] : []),
  );
  const lastReminderByCustomerId = new Map<string, Date>();
  for (const log of reminderLogs) {
    const customerId = log.entityType === JAR_LINE_CAMPAIGN_RECIPIENT_ENTITY
      ? log.entityId
      : customerIdByLineUserId.get(log.entityId);
    if (customerId && !lastReminderByCustomerId.has(customerId)) {
      lastReminderByCustomerId.set(customerId, log.createdAt);
    }
  }
  const balancesByCustomer = new Map(balances.map(row => [row.id, row]));

  const rows: JarMemberWorkspaceRow[] = customers.flatMap((customer) => {
    const balance = balancesByCustomer.get(customer.id);
    if (!balance) return [];
    return [{
      id: customer.id,
      customerId: customer.customerId,
      name: customer.name,
      phone: customer.phone,
      storeLabel: resolveSignupStoreLabel(balance.signupStore ?? balance.storeId) ?? balance.storeName ?? '—',
      serviceStatus: customer.services[0]?.serviceStatus ?? 'closed',
      lineLinked: Boolean(customer.lineUserId),
      points: balance.pointsBalance,
      redeemedCount: customer._count.jarCodesRedeemed,
      rewardCount: customer._count.rewardRedemptions + customer._count.groomingCoupons,
      lastExchangeAt: balance.lastExchangeAt?.toISOString() ?? null,
      lastReminderAt: lastReminderByCustomerId.get(customer.id)?.toISOString() ?? null,
      isTest: isTestJarMember(customer),
    }];
  });

  const messageLogs = campaignLogs.flatMap((log): JarMessageLogRow[] => {
    try {
      const metadata = JSON.parse(log.metadataJson ?? '{}') as Record<string, unknown>;
      return [{
        id: log.id,
        createdAt: log.createdAt.toISOString(),
        campaignName: String(metadata.campaignName ?? '未命名活動'),
        audienceConditions: String(metadata.audienceConditions ?? ''),
        exclusionConditions: String(metadata.exclusionConditions ?? ''),
        message: String(metadata.message ?? ''),
        preventDuplicates: Boolean(metadata.preventDuplicates),
        selectedCount: Number(metadata.selectedCount ?? 0),
        sent: Number(metadata.sent ?? 0),
        skipped: Number(metadata.skipped ?? 0),
        failed: Number(metadata.failed ?? 0),
      }];
    } catch {
      return [];
    }
  });

  return (
    <JarShell pathname="/jar-exchange/members" title="換罐會員" description="點數限綁定店家使用，換罐與獎勵次數保留歷史紀錄">
      <JarExchangeAddMemberPanel />
      <JarMemberWorkspace rows={rows} rewards={rewards.map(refillRewardOption)} messageLogs={messageLogs} />
    </JarShell>
  );
}
