import assert from 'node:assert/strict';
import test from 'node:test';

import { parseFinancialLedgerCutover } from '@/lib/finance/financial-ledger-cutover';

test('accepts ISO 8601 cutover values with an explicit timezone', () => {
  assert.equal(
    parseFinancialLedgerCutover('2026-12-04T16:30:00Z').toISOString(),
    '2026-12-04T16:30:00.000Z',
  );
  assert.equal(
    parseFinancialLedgerCutover('2026-12-05T00:30:00+08:00').toISOString(),
    '2026-12-04T16:30:00.000Z',
  );
  assert.equal(
    parseFinancialLedgerCutover('2026-12-04T08:30:00-08:00').toISOString(),
    '2026-12-04T16:30:00.000Z',
  );
});

test('rejects missing, blank, timezone-less and invalid cutover values', () => {
  for (const value of [
    undefined,
    '',
    '   ',
    '2026-12-04',
    '2026-12-04T16:30:00',
    '2026-12-04T16:30:00-00:00',
    '2026-02-30T16:30:00Z',
    'not-a-date',
  ]) {
    assert.throws(
      () => parseFinancialLedgerCutover(value),
      /FINANCIAL_LEDGER_CUTOVER_AT/,
    );
  }
});
