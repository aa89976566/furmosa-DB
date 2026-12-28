import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileFinancialEvents } from '@/lib/finance/reconcile-financial-events';

const sources = [
  { sourceKind: 'line_shop', sourceId: 'order-1', amountTwd: 520, merchantId: null },
  { sourceKind: 'refill', sourceId: 'refill-1', amountTwd: 129, merchantId: 'merchant-1' },
  { sourceKind: 'refill', sourceId: 'refill-2', amountTwd: 99, merchantId: 'merchant-1' },
] as const;

test('read-only reconciliation separates matches, missing, mismatches and unexpected events', () => {
  const report = reconcileFinancialEvents({
    sources,
    events: [
      {
        sourceKind: 'line_shop', sourceId: 'order-1', eventType: 'payment_confirmed',
        amountTwd: 520, merchantId: null, idempotencyKey: 'line-shop:order-1:paid',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 100, merchantId: 'merchant-1', idempotencyKey: 'refill:refill-1:paid-1',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 29, merchantId: 'merchant-1', idempotencyKey: 'refill:refill-1:paid-2',
      },
      {
        sourceKind: 'line_shop', sourceId: 'order-orphan', eventType: 'payment_confirmed',
        amountTwd: 300, merchantId: null, idempotencyKey: 'line-shop:orphan:paid',
      },
    ],
  });

  assert.deepEqual(report.summary, {
    sourceCount: 3,
    eventCount: 4,
    matchedCount: 2,
    missingCount: 1,
    mismatchCount: 0,
    unexpectedCount: 1,
  });
  assert.deepEqual(report.matched.map((row) => row.sourceId), ['order-1', 'refill-1']);
  assert.deepEqual(report.missing.map((row) => row.sourceId), ['refill-2']);
  assert.equal(report.matched[1]?.actualAmountTwd, 129);
  assert.equal(report.matched[1]?.eventCount, 2);
  assert.deepEqual(report.unexpected.map((row) => row.sourceId), ['order-orphan']);
});

test('repeated idempotency keys are reported as duplicate events', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[1]],
    events: [
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 100, merchantId: 'merchant-1', idempotencyKey: 'refill:payment-1:paid',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 29, merchantId: 'merchant-1', idempotencyKey: 'refill:payment-1:paid',
      },
    ],
  });

  assert.equal(report.mismatched[0]?.reason, 'duplicate_events');
  assert.equal(report.mismatched[0]?.actualAmountTwd, 129);
});

test('merchant mismatch is reported even when the amount matches', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[1]],
    events: [{
      sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
      amountTwd: 129, merchantId: 'merchant-other', idempotencyKey: 'refill:refill-1:paid',
    }],
  });

  assert.equal(report.mismatched[0]?.reason, 'merchant_mismatch');
  assert.equal(report.summary.matchedCount, 0);
});

test('non-payment events do not satisfy a paid source', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[0]],
    events: [{
      sourceKind: 'line_shop', sourceId: 'order-1', eventType: 'shipping_charged',
      amountTwd: 60, merchantId: null, idempotencyKey: 'line-shop:order-1:shipping',
    }],
  });

  assert.equal(report.summary.missingCount, 1);
  assert.equal(report.summary.eventCount, 0);
});

test('fractional legacy totals can never be rounded into a false match', () => {
  const report = reconcileFinancialEvents({
    sources: [{ sourceKind: 'line_shop', sourceId: 'order-fractional', amountTwd: 100.5, merchantId: null }],
    events: [{
      sourceKind: 'line_shop', sourceId: 'order-fractional', eventType: 'payment_confirmed',
      amountTwd: 101, merchantId: null, idempotencyKey: 'line-shop:order-fractional:paid',
    }],
  });

  assert.equal(report.mismatched[0]?.reason, 'invalid_source_amount');
  assert.equal(report.summary.matchedCount, 0);
});
