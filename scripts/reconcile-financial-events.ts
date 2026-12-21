/**
 * 唯讀核對既有已付款訂單與不可覆寫財務流水。
 *
 * 用法：npx tsx scripts/reconcile-financial-events.ts
 * 嚴格模式：npx tsx scripts/reconcile-financial-events.ts --strict
 * 需設定：FINANCIAL_LEDGER_CUTOVER_AT（含時區的 ISO 8601）
 *
 * 本工具永遠不套用 migration、不回填、不修正資料。
 */
import { PrismaClient } from '@prisma/client';
import {
  reconcileFinancialEvents,
  type FinancialEventFact,
  type FinancialSourceFact,
} from '../lib/finance/reconcile-financial-events';
import { parseFinancialLedgerCutover } from '../lib/finance/financial-ledger-cutover';

const prisma = new PrismaClient();

async function main() {
  const tableRows = await prisma.$queryRaw<Array<{ present: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'financial_events'
    ) AS present
  `;
  const ledgerTablePresent = tableRows[0]?.present === true;

  if (!ledgerTablePresent) {
    console.log(JSON.stringify({
      ok: false,
      readOnly: true,
      ledgerTablePresent,
      migrationRequired: true,
      message: 'financial_events 尚未建立；未執行 migration，也未修改任何資料。',
    }, null, 2));
    return;
  }

  const cutoverAt = parseFinancialLedgerCutover(process.env.FINANCIAL_LEDGER_CUTOVER_AT);

  const sources = prisma.$queryRaw<FinancialSourceFact[]>`
    SELECT
      'line_shop'::text AS "sourceKind",
      "id"::text AS "sourceId",
      "total"::double precision AS "amountTwd",
      "merchantId"::text AS "merchantId",
      NULL::jsonb AS "refillPayments",
      NULL::jsonb AS "refillOrder",
      jsonb_build_object(
        'refunded', "paymentStatus" = 'refunded',
        'paidMonth', to_char("paid_at" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Taipei', 'YYYY-MM'),
        'inPeriod', "paid_at" >= ${cutoverAt},
        'merchandiseTwd', CASE WHEN "external_store" = 'line-chat' THEN "subtotal" - "discount" END,
        'shippingTwd', CASE WHEN "external_store" = 'line-chat' THEN "shippingFee" END
      ) AS shop
    FROM "Order" o
    WHERE "source" = 'line'
      AND "paymentStatus" IN ('paid', 'refunded')
      AND ("paid_at" >= ${cutoverAt} OR EXISTS (
        SELECT 1 FROM "financial_events" r
        WHERE r."order_id" = o."id" AND r."source_kind" = 'line_shop'
          AND r."event_type" = 'reversal' AND r."occurred_at" >= ${cutoverAt}
      ))

    UNION ALL

    SELECT
      'refill'::text AS "sourceKind",
      r."id"::text AS "sourceId",
      SUM(p."amount") FILTER (WHERE p."paid_at" >= ${cutoverAt})::integer AS "amountTwd",
      r."merchant_id"::text AS "merchantId",
      jsonb_agg(jsonb_build_object(
        'paymentOrderId', p."id", 'purpose', p."purpose", 'amountTwd', p."amount",
        'month', to_char(p."paid_at" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Taipei', 'YYYY-MM')
      ) ORDER BY p."paid_at", p."id") FILTER (WHERE p."paid_at" >= ${cutoverAt}) AS "refillPayments",
      jsonb_build_object(
        'orderType', r.order_type, 'deliveryMode', r.delivery_mode, 'baseAmount', r.base_amount,
        'extraAmount', r.extra_amount, 'totalAmount', r.total_amount, 'receiptCount', count(*),
        'basePaid', COALESCE(sum(p.amount) FILTER (WHERE p.purpose = 'refill'), 0),
        'topupPaid', COALESCE(sum(p.amount) FILTER (WHERE p.purpose = 'extra_topup'), 0),
        'completedAt', r.completed_at AT TIME ZONE 'UTC', 'jarId', j.id,
        'creditIds', ARRAY(
          SELECT l.id FROM member_points_ledger l
          WHERE l.customer_id = r.customer_id AND l.points_change = 1 AND (
            (l.source_type = 'jar_code_redeem' AND l.source_ref_id = j.id) OR
            (l.source_type = 'refill_completed' AND l.source_ref_id = r.id)
          ) ORDER BY l.id
        )
      ) AS "refillOrder",
      NULL::jsonb AS shop
    FROM "refill_orders" r
    INNER JOIN "payment_orders" p
      ON p."refill_order_id" = r."id"
      AND p."status" = 'paid'
      AND p."paid_at" IS NOT NULL
    LEFT JOIN jar_codes j ON j.code = r.new_container_serial
      AND j.redeemed_by_customer_id = r.customer_id AND j.issued_merchant_id = r.merchant_id
    WHERE r."status" <> 'cancelled'
    GROUP BY r."id", r."merchant_id", r."customer_id", j.id
    HAVING bool_or(p."paid_at" >= ${cutoverAt})
  `;

  const events = prisma.$queryRaw<FinancialEventFact[]>`
    SELECT
      "id" AS "eventId", "reverses_event_id" AS "reversesEventId",
      "occurred_at" AS "occurredAt", "occurred_at" < ${cutoverAt} AS "contextOnly",
      "source_kind"::text AS "sourceKind",
      COALESCE("order_id", "refill_order_id")::text AS "sourceId",
      "event_type"::text AS "eventType",
      "amount_twd"::integer AS "amountTwd",
      "merchant_id"::text AS "merchantId",
      "idempotency_key"::text AS "idempotencyKey",
      "metadata"->>'paymentOrderId' AS "paymentOrderId",
      "metadata"->>'purpose' AS "purpose",
      to_char("occurred_at" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Taipei', 'YYYY-MM') AS "month"
    FROM "financial_events" e
    WHERE (("event_type" = 'payment_confirmed' OR ("source_kind" = 'line_shop' AND "event_type" = 'reversal'))
      AND "occurred_at" >= ${cutoverAt})
      OR ("source_kind" = 'line_shop' AND "event_type" = 'payment_confirmed' AND "order_id" IN (
        SELECT r."order_id" FROM "financial_events" r
        WHERE r."source_kind" = 'line_shop' AND r."event_type" = 'reversal'
          AND r."occurred_at" >= ${cutoverAt}
      ))
  `;

  // Source state and its append-only entries must come from the same snapshot.
  const [sourceRows, eventRows] = await prisma.$transaction([sources, events], { isolationLevel: 'RepeatableRead' });
  const report = reconcileFinancialEvents({ sources: sourceRows, events: eventRows });
  const clean = report.summary.missingCount === 0
    && report.summary.mismatchCount === 0
    && report.summary.unexpectedCount === 0;

  console.log(JSON.stringify({
    ok: clean,
    readOnly: true,
    ledgerTablePresent,
    migrationRequired: false,
    cutoverAt: cutoverAt.toISOString(),
    generatedAt: new Date().toISOString(),
    ...report,
  }, null, 2));

  if (process.argv.includes('--strict') && !clean) process.exitCode = 2;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
