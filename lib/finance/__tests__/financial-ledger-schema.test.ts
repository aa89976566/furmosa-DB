import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const schema = readFileSync(new URL('../../../prisma/schema.prisma', import.meta.url), 'utf8');
const migration = readFileSync(
  new URL('../../../prisma/migrations/20261204120000_add_financial_events/migration.sql', import.meta.url),
  'utf8',
);

test('financial events are additive, integer-valued, idempotent and append-only by contract', () => {
  const model = schema.slice(schema.indexOf('model FinancialEvent'), schema.indexOf('model FinancialEvent') + 2400);

  assert.match(model, /amountTwd\s+Int\s+@map\("amount_twd"\)/);
  assert.match(model, /idempotencyKey\s+String\s+@unique/);
  assert.match(model, /reversesEventId\s+String\?/);
  assert.match(model, /orderId\s+String\?/);
  assert.match(model, /refillOrderId\s+String\?/);
  assert.match(model, /metadata\s+Json/);
  assert.doesNotMatch(model, /updatedAt/);
  assert.doesNotMatch(model, /deletedAt/);
});

test('migration accepts exactly one order source and prevents mutation or deletion', () => {
  assert.match(migration, /financial_events_exactly_one_source/);
  assert.match(migration, /\("order_id" IS NOT NULL AND "refill_order_id" IS NULL\)/);
  assert.match(migration, /\("order_id" IS NULL AND "refill_order_id" IS NOT NULL\)/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION prevent_financial_event_mutation/);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON "financial_events"/);
  assert.match(migration, /financial_events_idempotency_key_key/);
});

test('migration binds merchant attribution and reversal semantics to the source event', () => {
  assert.match(migration, /validate_financial_event_insert/);
  assert.match(migration, /NEW\."merchant_id" IS DISTINCT FROM source_merchant_id/);
  assert.match(migration, /NEW\."source_kind" <> 'refill'/);
  assert.match(migration, /NEW\."amount_twd" <> -original_event\."amount_twd"/);
  assert.match(migration, /NEW\."event_type" <> 'reversal'/);
  assert.match(migration, /BEFORE INSERT ON "financial_events"/);
});

test('migration keeps the server-only financial ledger out of the Supabase Data API', () => {
  assert.match(migration, /ALTER TABLE "financial_events" ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /rolname = 'anon'/);
  assert.match(migration, /rolname = 'authenticated'/);
  assert.match(migration, /REVOKE ALL ON TABLE public\."financial_events" FROM anon/);
  assert.match(migration, /REVOKE ALL ON TABLE public\."financial_events" FROM authenticated/);
  assert.doesNotMatch(migration, /CREATE POLICY|GRANT\s+/i);
});
