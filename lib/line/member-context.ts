import { Prisma } from '@prisma/client';
import { storePointsSql } from '@/lib/jar-exchange/store-points';
import { timeLineRead } from '@/lib/line/webhook-timing';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { prisma } from '@/lib/prisma';

export type LineMemberCustomer = NonNullable<
  Awaited<ReturnType<typeof findCustomerByLineUserId>>
>;

export type LineMemberContext =
  | { state: 'guest'; customer: null; storeId: null; storeName: null }
  | {
      state: 'member_missing_store';
      lineUserId: string;
      customer: LineMemberCustomer;
      storeId: null;
      storeName: string | null;
    }
  | {
      state: 'member_store_reference';
      lineUserId: string;
      customer: LineMemberCustomer;
      storeId: null;
      storeName: string | null;
    }
  | {
      state: 'member_ready';
      lineUserId: string;
      customer: LineMemberCustomer;
      storeId: string;
      storeName: string | null;
    };

type MemberContextOptions = {
  findCustomer?: typeof findCustomerByLineUserId;
};

const inFlightLookups = new Map<string, Promise<LineMemberContext>>();

type PointsSummary = {
  pointsBalance: number;
  storePointsBalance: number;
  jarsDeposited: number;
};

// Keep LINE and LIFF on the same ledger ordering and store attribution. The
// SQL is evaluated for the current member on every read, never cached.
function linePointsFields() {
  return Prisma.sql`
           COALESCE((SELECT l.balance_after FROM member_points_ledger l
                     WHERE l.customer_id = c.id ORDER BY l.created_at DESC, l.id DESC LIMIT 1), 0) AS "pointsBalance",
           ${storePointsSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`)} AS "storePointsBalance",
           (SELECT COUNT(*)::int FROM jar_codes j
            WHERE j.redeemed_by_customer_id = c.id AND j.status = 'used') AS "jarsDeposited"
  `;
}

function checkPointsSummary(row: PointsSummary) {
  if (!Number.isInteger(row.pointsBalance) || !Number.isInteger(row.storePointsBalance) || !Number.isInteger(row.jarsDeposited)) {
    throw new Error('Incomplete LINE membership summary');
  }
}

/** LIFF needs the historical redemption count, not the service state or last
 * activity time. Keep all counters in the same statement as both balances. */
export async function readLineDashboardStats(customer: LineMemberCustomer) {
  const [row] = await prisma.$queryRaw<(PointsSummary & { rewardsRedeemed: number })[]>`
    SELECT ${linePointsFields()},
           ((SELECT count(*) FROM reward_redemptions r WHERE r.customer_id = c.id AND r.coupon_status <> 'cancelled')
            + (SELECT count(*) FROM coupons g WHERE g.user_id = c.id AND g.points_used > 0))::int AS "rewardsRedeemed"
    FROM "Customer" c
    WHERE c.id = ${customer.id}
      AND c.store_id IS NOT DISTINCT FROM ${customer.storeId}::text
      AND c.signup_store IS NOT DISTINCT FROM ${customer.signupStore}::text
  `;
  if (!row) throw new Error('合作店家資料已更新，請重新查詢。');
  checkPointsSummary(row);
  if (!Number.isInteger(row.rewardsRedeemed)) throw new Error('目前無法讀取兌換紀錄，請稍後再試。');
  return row;
}

/** One database snapshot per tap. Use the same tie-breaker as getPointsSnapshot.
 * Mirror listCouponsForCustomer's inclusive UTC millisecond expiry and
 * REFILL_PAID_OPEN_STATUSES. The independent counts avoid multiplying rows.
 * The LINE user comes from the signed event, never from button parameters. */
export async function readLinePointsCard(lineUserId: string) {
  return timeLineRead(() => readLinePointsCardRaw(lineUserId));
}

async function readLinePointsCardRaw(lineUserId: string) {
  const key = lineUserId.trim();
  if (!key) throw new Error('Missing LINE identity');
  const rows = await prisma.$queryRaw<(LineMemberCustomer & PointsSummary & {
    availableCouponCount?: number; pendingPreorderCount?: number;
  })[]>`
    SELECT c.id, c."customerId", c.name, c."lineDisplay", c.pet_name AS "petName",
           c.store_id AS "storeId", c.signup_store AS "signupStore", c.store_name AS "storeName",
           ${linePointsFields()},
           (SELECT COUNT(*)::int FROM coupons g
            WHERE g.user_id = c.id AND g.status = 'available'
              AND g.expires_at >= date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
           ) AS "availableCouponCount",
           (SELECT COUNT(*)::int FROM refill_orders r
            WHERE r.customer_id = c.id
              AND r.status IN ('paid_waiting_return', 'old_container_verified', 'awaiting_extra_payment')
           ) AS "pendingPreorderCount"
    FROM "Customer" c WHERE c."lineUserId" = ${key}
    LIMIT 2
  `;
  if (rows.length > 1) throw new Error('Ambiguous LINE membership');
  const row = rows[0];
  if (row) checkPointsSummary(row);
  return {
    member: classifyMember(row ?? null, key),
    pointsBalance: row?.pointsBalance ?? 0,
    storePointsBalance: row?.storePointsBalance ?? 0,
    jarsDeposited: row?.jarsDeposited ?? 0,
    availableCouponCount: row?.availableCouponCount,
    pendingPreorderCount: row?.pendingPreorderCount,
  };
}

function classifyMember(customer: LineMemberCustomer | null, lineUserId: string): LineMemberContext {
  if (!customer) {
    return { state: 'guest', customer: null, storeId: null, storeName: null };
  }
  const storeId = customer.storeId?.trim() || customer.signupStore?.trim() || null;
  if (!storeId) {
    return {
      // 舊資料僅有店名或非空欄位也屬於原店，不能由會員自行改綁。
      state: customer.storeName?.trim() || customer.storeId || customer.signupStore
        ? 'member_store_reference' : 'member_missing_store',
      customer, lineUserId,
      storeId: null,
      storeName: customer.storeName ?? null,
    };
  }
  return {
    state: 'member_ready',
    customer, lineUserId,
    storeId,
    storeName: customer.storeName ?? null,
  };
}

export async function resolveLineMemberContext(
  lineUserId: string,
  options?: MemberContextOptions,
): Promise<LineMemberContext> {
  const key = lineUserId.trim();
  if (!key) throw new Error('Missing LINE identity');
  const existing = inFlightLookups.get(key);
  if (existing) return existing;

  const findCustomer = options?.findCustomer ?? findCustomerByLineUserId;
  const lookup = timeLineRead(() => findCustomer(key)).then(customer => classifyMember(customer, key));
  inFlightLookups.set(key, lookup);
  try {
    return await lookup;
  } finally {
    if (inFlightLookups.get(key) === lookup) inFlightLookups.delete(key);
  }
}
