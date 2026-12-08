import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const schema = readFileSync(new URL('../../../prisma/schema.prisma', import.meta.url), 'utf8');
const migration = readFileSync(
  new URL('../../../prisma/migrations/20261204160000_add_order_paid_at/migration.sql', import.meta.url),
  'utf8',
);

test('Order has an optional paidAt field for the first confirmed payment time', () => {
  const model = schema.slice(schema.indexOf('model Order {'), schema.indexOf('model OrderItem {'));
  assert.match(model, /paidAt\s+DateTime\?\s+@map\("paid_at"\)/);
  assert.match(model, /@@index\(\[source, paymentStatus, paidAt\]\)/);
});

test('paidAt migration is additive and never invents historical payment times', () => {
  assert.match(migration, /ALTER TABLE "Order" ADD COLUMN "paid_at" TIMESTAMP\(3\);/);
  assert.match(migration, /CREATE INDEX "Order_source_paymentStatus_paid_at_idx"/);
  assert.doesNotMatch(migration, /\bUPDATE\b/i);
  assert.doesNotMatch(migration, /\bDELETE\b/i);
  assert.doesNotMatch(migration, /\bDROP\b/i);
  assert.doesNotMatch(migration, /DEFAULT/i);
  assert.doesNotMatch(migration, /NOT NULL/i);
});
