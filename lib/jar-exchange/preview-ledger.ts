import { Prisma } from '@prisma/client';
import { getCurrentUser } from '@/lib/auth';
import { pickupEntryEnabled } from '@/lib/refill/pickup-points';
import { EXCLUDED_JAR_CODES } from './code-management';
import { storePointsLedgerSql } from './store-points';

type LedgerCheck = {
  credited: number; unassigned: number; manual: number; coupon: number;
  net: number; held: number; available: number; total: number;
};

const member = 'furmosa-9903';
const receipt = 'cmxqsytas0002yzwn1p5i4so6';

// One HQ-only receipt, no customer-supplied order selector. Keep the ledger
// attribution, debit reservations and balance cap identical to the LINE view.
export async function readPreviewLedger(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  customer: { id: string; customerId: string },
): Promise<LedgerCheck | null> {
  if (!pickupEntryEnabled() || customer.customerId !== member || (await getCurrentUser())?.role !== 'admin') return null;

  const ledger = storePointsLedgerSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`);
  const [check] = await db.$queryRaw<LedgerCheck[]>`
    SELECT summary.*
    FROM "Customer" c
    JOIN refill_orders o ON o.customer_id = c.id AND o.id = ${receipt}
    JOIN "Merchant" m ON m.id = o.merchant_id AND m.status = 'active'
    JOIN jar_codes j ON j.code = o.new_container_serial AND j.redeemed_by_customer_id = c.id
    CROSS JOIN LATERAL (
      ${ledger}
      SELECT breakdown.*, b.net::int, b.held::int, b.available, b.total
      FROM sp_balance b
      JOIN sp_target t ON t.merchant_id = o.merchant_id
      JOIN sp_alias a ON a.key = o.merchant_id AND a.store_key = t.store_key
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(u.amount) FILTER (
                 WHERE u.store_key = t.store_key AND e.credit_ref = 'jar:' || j.code AND u.amount = 1
               ), 0)::int AS credited,
               coalesce(sum(u.amount) FILTER (
                 WHERE u.store_key IS NULL AND u.amount > 0 AND e.credit_ref IS DISTINCT FROM 'jar:' || j.code
               ), 0)::int AS unassigned,
               coalesce(sum(u.amount) FILTER (
                 WHERE u.store_key IS NULL AND u.amount > 0 AND l.source_type = 'manual_adjustment'
               ), 0)::int AS manual,
               coalesce(sum(u.amount) FILTER (
                 WHERE u.store_key = t.store_key AND u.amount < 0 AND l.source_type = 'grooming_coupon_redemption'
               ), 0)::int AS coupon
        FROM sp_units u JOIN sp_events e ON e.seq = u.first_seq
        JOIN member_points_ledger l ON l.id = e.id
      ) breakdown
    ) summary
    WHERE c.id = ${customer.id} AND c."customerId" = ${member}
      AND o.status = 'completed' AND o.paid_at IS NOT NULL AND o.completed_at IS NOT NULL
      AND coalesce(o.delivered_quantity, 1) = 1 AND o.old_container_serial IS DISTINCT FROM j.code
      AND j.code NOT IN (${Prisma.join([...EXCLUDED_JAR_CODES])}) AND j.point_value = 1
      AND j.issued_at IS NOT NULL AND j.issued_merchant_id = o.merchant_id
      AND (j.returned_merchant_id IS NULL OR j.returned_merchant_id = o.merchant_id)
      AND (j.status = 'issued' OR (j.status = 'used' AND j.returned_merchant_id = o.merchant_id))
      AND NOT EXISTS (SELECT 1 FROM refill_orders x WHERE x.new_container_serial = j.code AND x.id <> o.id)
      AND (SELECT count(*) = 1 AND bool_and(l.customer_id = c.id AND l.points_change = 1)
           FROM member_points_ledger l
           WHERE (l.source_type = 'jar_code_redeem' AND l.source_ref_id = j.id)
              OR (l.source_type = 'refill_completed' AND l.source_ref_id = o.id))
  `;
  return check ?? null;
}
