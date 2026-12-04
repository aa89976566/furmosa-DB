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

test('financial reconciliation uses one approved cutover for sources and events', () => {
  assert.match(source, /parseFinancialLedgerCutover\(process\.env\.FINANCIAL_LEDGER_CUTOVER_AT\)/);
  assert.match(source, /"paid_at" >= \$\{cutoverAt\}/);
  assert.match(source, /p\."paid_at" >= \$\{cutoverAt\}/);
  assert.match(source, /"occurred_at" >= \$\{cutoverAt\}/);
  assert.match(source, /cutoverAt: cutoverAt\.toISOString\(\)/);
  assert.doesNotMatch(source, /"orderedAt"\s*>=|"createdAt"\s*>=|"updatedAt"\s*>=/);
});
