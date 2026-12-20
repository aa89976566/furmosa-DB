import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { prisma } from '@/lib/prisma';

export type LineMemberCustomer = NonNullable<
  Awaited<ReturnType<typeof findCustomerByLineUserId>>
>;

export type LineMemberContext =
  | { state: 'guest'; customer: null; storeId: null; storeName: null }
  | {
      state: 'member_missing_store';
      customer: LineMemberCustomer;
      storeId: null;
      storeName: string | null;
    }
  | {
      state: 'member_store_reference';
      customer: LineMemberCustomer;
      storeId: null;
      storeName: string | null;
    }
  | {
      state: 'member_ready';
      customer: LineMemberCustomer;
      storeId: string;
      storeName: string | null;
    };

type MemberContextOptions = {
  findCustomer?: typeof findCustomerByLineUserId;
};

const inFlightLookups = new Map<string, Promise<LineMemberContext>>();

/** One database snapshot per tap. Use the same tie-breaker as getPointsSnapshot.
 * The LINE user comes from the signed event, never from button parameters. */
export async function readLinePointsCard(lineUserId: string) {
  const key = lineUserId.trim();
  if (!key) throw new Error('Missing LINE identity');
  const rows = await prisma.$queryRaw<(LineMemberCustomer & {
    pointsBalance: number; jarsDeposited: number;
  })[]>`
    SELECT c.id, c."customerId", c.name, c."lineDisplay", c.pet_name AS "petName",
           c.store_id AS "storeId", c.signup_store AS "signupStore", c.store_name AS "storeName",
           COALESCE((SELECT l.balance_after FROM member_points_ledger l
                     WHERE l.customer_id = c.id ORDER BY l.created_at DESC, l.id DESC LIMIT 1), 0) AS "pointsBalance",
           (SELECT COUNT(*)::int FROM jar_codes j
            WHERE j.redeemed_by_customer_id = c.id AND j.status = 'used') AS "jarsDeposited"
    FROM "Customer" c WHERE c."lineUserId" = ${key}
    LIMIT 2
  `;
  if (rows.length > 1) throw new Error('Ambiguous LINE membership');
  const row = rows[0];
  return {
    member: classifyMember(row ?? null),
    pointsBalance: row?.pointsBalance ?? 0,
    jarsDeposited: row?.jarsDeposited ?? 0,
  };
}

function classifyMember(customer: LineMemberCustomer | null): LineMemberContext {
  if (!customer) {
    return { state: 'guest', customer: null, storeId: null, storeName: null };
  }
  const storeId = customer.storeId?.trim() || customer.signupStore?.trim() || null;
  if (!storeId) {
    return {
      // 舊資料僅有店名或非空欄位也屬於原店，不能由會員自行改綁。
      state: customer.storeName?.trim() || customer.storeId || customer.signupStore
        ? 'member_store_reference' : 'member_missing_store',
      customer,
      storeId: null,
      storeName: customer.storeName ?? null,
    };
  }
  return {
    state: 'member_ready',
    customer,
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
  const lookup = findCustomer(key).then(classifyMember);
  inFlightLookups.set(key, lookup);
  try {
    return await lookup;
  } finally {
    if (inFlightLookups.get(key) === lookup) inFlightLookups.delete(key);
  }
}
