import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(
  new URL('../../../scripts/reconcile-financial-events.ts', import.meta.url),
  'utf8',
);

test('financial reconciliation command is permanently read-only', () => {
  assert.match(source, /information_schema\.tables/);
  assert.match(source, /SELECT/);
  assert.match(source, /reconcileFinancialEvents/);
  assert.doesNotMatch(source, /\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/);
  assert.doesNotMatch(source, /\$executeRaw/);
  assert.doesNotMatch(source, /--apply/);
});

test('missing ledger table is reported without attempting a migration', () => {
  assert.match(source, /ledgerTablePresent/);
  assert.match(source, /migrationRequired/);
  assert.doesNotMatch(source, /migrate deploy|prisma migrate/);
});
