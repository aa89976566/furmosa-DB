import { Prisma } from '@prisma/client';

type Reader = Pick<Prisma.TransactionClient, '$queryRaw'>;
type MemberStore = { storeId: string | null; signupStore: string | null; storeName: string | null };

/**
 * An alias is usable only when it belongs to exactly one physical store.
 * A historical Merchant or Store may exist by itself. Never join by a display
 * name or move points when a partner becomes inactive. The slug conversion
 * mirrors merchantToStoreSlug. Duplicate normalized merchant codes fail closed.
 */
function directorySql(store: Prisma.Sql, signup: Prisma.Sql) {
  return Prisma.sql`
    sp_directory AS (
      SELECT COALESCE(s.id, m.id) AS store_key, s.id AS sid, s.slug, m.id AS mid, m."merchantId" AS code,
             count(m.id) OVER (PARTITION BY s.id, COALESCE(s.id, m.id)) AS owners
      FROM stores s FULL JOIN "Merchant" m ON s.slug = replace(lower(btrim(m."merchantId")), '-', '_')
    ),
    sp_candidates AS (
      SELECT a.key, min(d.store_key) AS store_key, min(d.mid) AS merchant_id
      FROM sp_directory d
      CROSS JOIN LATERAL (VALUES (d.sid), (d.slug), (d.mid), (d.code)) a(key)
      WHERE a.key IS NOT NULL AND btrim(a.key) <> ''
      GROUP BY a.key
      HAVING count(DISTINCT (d.sid, d.mid)) = 1 AND max(d.owners) <= 1
    ),
    sp_alias AS (
      -- Exclude a physical ID that also identifies another branch's slug/code.
      SELECT a.* FROM sp_candidates a
      JOIN sp_candidates canonical ON canonical.key = a.store_key AND canonical.store_key = a.store_key
    ),
    sp_target AS (
      SELECT min(a.store_key) AS store_key, min(a.merchant_id) AS merchant_id
      FROM (VALUES (btrim(${store}::text)), (btrim(${signup}::text))) t(key)
      LEFT JOIN sp_alias a ON a.key = t.key
      WHERE t.key <> ''
      HAVING count(a.store_key) = count(*) AND count(DISTINCT a.store_key) = 1
    )
  `;
}

/** Read the binding under the caller's existing member lock. A reward partner
 * may restrict this store, but it can never supply an otherwise missing binding. */
export async function resolveMemberPointsStore(
  db: Reader, customerId: string, partnerMerchantId?: string | null,
) {
  const [row] = await db.$queryRaw<(MemberStore & { storeKey: string | null })[]>`
    SELECT (WITH ${directorySql(Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`)}
            SELECT store_key FROM sp_target
            WHERE ${partnerMerchantId ?? null}::text IS NULL OR merchant_id = ${partnerMerchantId ?? null}) AS "storeKey",
           c.store_id AS "storeId", c.signup_store AS "signupStore", c.store_name AS "storeName"
    FROM "Customer" c WHERE c.id = ${customerId}
  `;
  if (!row?.storeKey) return null;
  const { storeKey, ...member } = row;
  return { storeKey, member };
}

/** Match both bindings to one active merchant using the same directory as the
 * points ledger. A display name alone prompts review, never a serial credit. */
export async function resolveJarPointsMerchant(db: Reader, customerId: string) {
  const [row] = await db.$queryRaw<{ jarPointsMerchantId: string | null; hasBinding: boolean }[]>`
    SELECT (WITH ${directorySql(Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`)}
            SELECT m.id FROM sp_target t
            JOIN "Merchant" m ON m.id = t.merchant_id
            JOIN sp_alias a ON a.key = m.id AND a.store_key = t.store_key
            WHERE m.status = 'active') AS "jarPointsMerchantId",
           COALESCE(NULLIF(btrim(c.store_id), ''), NULLIF(btrim(c.signup_store), ''),
                    NULLIF(btrim(c.store_name), '')) IS NOT NULL AS "hasBinding"
    FROM "Customer" c WHERE c.id = ${customerId}
  `;
  return row ? { merchantId: row.jarPointsMerchantId, hasBinding: row.hasBinding } : null;
}

/** For adjustments and generic rewards without immutable store provenance.
 * Only call from the transaction creating the ledger row, with the server-resolved
 * store key. Keep the original request/reward id and human note untouched. */
export async function recordStorePointsAttribution(
  db: Pick<Prisma.TransactionClient, 'statusAuditLog'>, ledgerId: string, storeKey: string,
) {
  if (!ledgerId.trim() || !storeKey.trim()) throw new Error('點數或店家資料不完整');
  await db.statusAuditLog.create({
    data: {
      entityType: 'member_points_ledger', entityId: ledgerId,
      newStatus: 'store:v1:' + storeKey.trim(), actorType: 'system',
    },
  });
}

/**
 * Correlated scalar for the one-query LINE summary and locked redemption path.
 * Only ledger changes count. Never add points for a delivery without a credit,
 * infer old points from today's membership, or release a debit on voucher expiry.
 * Unresolved positives remain in the overall ledger. An unresolved debit can
 * reserve only the points a store already held when that debit was recorded.
 */
export function storePointsLedgerSql(
  customerId: Prisma.Sql, storeKey: Prisma.Sql, signupStore: Prisma.Sql = Prisma.sql`NULL`,
): Prisma.Sql {
  return Prisma.sql`
    WITH RECURSIVE ${directorySql(storeKey, signupStore)},
    sp_entries AS (
      SELECT l.id, l.created_at, l.balance_after, l.points_change,
             CASE WHEN l.points_change > 0 THEN COALESCE(
               'jar:' || COALESCE(j.code, NULLIF(btrim(r.new_container_serial), '')),
               'order:' || r.id
             ) END AS credit_ref,
             CASE
               WHEN l.source_type = 'jar_code_redeem' AND l.points_change = 1 AND j.point_value = 1
                 AND (j.returned_merchant_id IS NULL OR j.issued_merchant_id IS NULL
                      OR j.returned_merchant_id = j.issued_merchant_id)
                 THEN COALESCE(j.returned_merchant_id, j.issued_merchant_id)
               WHEN l.source_type = 'refill_completed' AND l.points_change = 1 THEN r.merchant_id
               WHEN l.source_type = 'grooming_coupon_redemption' AND l.points_change < 0 THEN g.store_id
               WHEN l.source_type IN ('manual_adjustment', 'campaign_bonus', 'reward_redemption')
                 AND tag.n = 1 THEN tag.key
             END AS event_key,
             tag.n AS tag_count, tag.key AS tag_key
      FROM member_points_ledger l
      LEFT JOIN jar_codes j ON l.source_type = 'jar_code_redeem' AND j.id = l.source_ref_id
        AND j.redeemed_by_customer_id = l.customer_id
      LEFT JOIN refill_orders r ON l.source_type = 'refill_completed' AND r.id = l.source_ref_id
        AND r.customer_id = l.customer_id AND r.status = 'completed'
      LEFT JOIN coupons g ON l.source_type = 'grooming_coupon_redemption' AND g.id = l.source_ref_id
        AND g.user_id = l.customer_id
      LEFT JOIN LATERAL (
        SELECT count(*) AS n, min(substr(log.new_status, length('store:v1:') + 1)) AS key
        FROM status_audit_logs log
        WHERE log.entity_type = 'member_points_ledger' AND log.entity_id = l.id
          AND log.new_status LIKE 'store:v1:%'
      ) tag ON true
      WHERE l.customer_id = ${customerId}
    ),
    sp_events AS (
      SELECT e.id, e.credit_ref, e.points_change, row_number() OVER (ORDER BY e.created_at, e.id) AS seq,
             CASE WHEN e.tag_count = 0 OR (e.tag_count = 1 AND t.store_key = a.store_key)
                  THEN a.store_key END AS store_key
      FROM sp_entries e
      LEFT JOIN sp_alias a ON a.key = e.event_key
      LEFT JOIN sp_alias t ON t.key = e.tag_key
    ),
    sp_units AS (
      -- A serial can also have an old refill_completed credit. Count once
      -- only if all matching credits agree. Debits remain separate entries.
      SELECT CASE WHEN count(store_key) = count(*) AND count(DISTINCT store_key) = 1
                  THEN min(store_key) END AS store_key,
             min(points_change) AS amount, min(seq) AS first_seq
      FROM sp_events
      GROUP BY credit_ref, CASE WHEN credit_ref IS NULL THEN id END
    ),
    sp_history AS (
      SELECT first_seq, store_key, amount,
             sum(CASE WHEN store_key IS NOT NULL THEN amount ELSE 0 END)
               OVER (ORDER BY first_seq) AS confirmed
      FROM sp_units
      WHERE store_key = (SELECT store_key FROM sp_target) OR (store_key IS NULL AND amount < 0)
    ),
    sp_unknown AS (
      SELECT row_number() OVER (ORDER BY first_seq) AS n, confirmed, -amount::bigint AS debit
      FROM sp_history WHERE store_key IS NULL
    ),
    sp_reserves(n, held) AS (
      -- Walk only unresolved debits. A prior reservation cannot be reused.
      -- Clamp the additional hold, never the known balance: a real deficit
      -- must survive an intervening unknown debit.
      SELECT 0::bigint, 0::bigint
      UNION ALL
      SELECT u.n, r.held + least(u.debit, greatest(0, u.confirmed - r.held))
      FROM sp_reserves r JOIN sp_unknown u ON u.n = r.n + 1
    ),
    sp_totals AS (
      SELECT COALESCE((SELECT balance_after FROM sp_entries ORDER BY created_at DESC, id DESC LIMIT 1), 0) AS total,
             COALESCE((SELECT confirmed FROM sp_history ORDER BY first_seq DESC LIMIT 1), 0) AS net,
             (SELECT max(held) FROM sp_reserves) AS held
    ),
    sp_balance AS (
      SELECT total, net, held, greatest(0, least(total, net - held))::int AS available FROM sp_totals
    )`;
}

export function storePointsSql(
  customerId: Prisma.Sql, storeKey: Prisma.Sql, signupStore: Prisma.Sql = Prisma.sql`NULL`,
): Prisma.Sql {
  return Prisma.sql`(${storePointsLedgerSql(customerId, storeKey, signupStore)} SELECT available FROM sp_balance)`;
}

function readBalance(rows: { pointsBalance: number }[]) {
  const value = rows[0]?.pointsBalance;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('無法確認本店點數');
  return value;
}

export async function getStorePointsBalance(
  db: Reader, customerId: string, storeKey: string | null | undefined, signupStore?: string | null,
) {
  if (!storeKey?.trim() && !signupStore?.trim()) return 0;
  const balance = storePointsSql(Prisma.sql`${customerId}`, Prisma.sql`${storeKey ?? null}`, Prisma.sql`${signupStore ?? null}`);
  return readBalance(await db.$queryRaw<{ pointsBalance: number }[]>`SELECT ${balance} AS "pointsBalance"`);
}

export async function getMemberStorePointsBalance(db: Reader, customerId: string) {
  const balance = storePointsSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`, Prisma.sql`c.signup_store`);
  const rows = await db.$queryRaw<{ pointsBalance: number }[]>`
    SELECT ${balance} AS "pointsBalance" FROM "Customer" c WHERE c.id = ${customerId}
  `;
  return rows.length ? readBalance(rows) : 0;
}
