import assert from 'node:assert/strict';
import test from 'node:test';
import {
  projectSettlementParents,
  type SettlementOrder,
  type SettlementTransaction,
} from '../settlement-parent-verifier.ts';

const order = (change: Partial<SettlementOrder> = {}): SettlementOrder => ({
  source: 'shopify',
  store: 'demo.myshopify.com',
  sourceOrderId: 'order-1',
  currency: 'TWD',
  totalMinor: 51000,
  omsStatus: 'NEW',
  transportVerified: true,
  ...change,
});

const capture = (change: Partial<SettlementTransaction> = {}): SettlementTransaction => ({
  transactionId: 'capture-1',
  kind: 'capture',
  source: 'shopify',
  store: 'demo.myshopify.com',
  sourceOrderId: 'order-1',
  amountMinor: 51000,
  currency: 'TWD',
  status: 'succeeded',
  transportVerified: true,
  ...change,
});

const refund = (change: Partial<SettlementTransaction> = {}): SettlementTransaction => ({
  transactionId: 'refund-1',
  kind: 'refund',
  source: 'shopify',
  store: 'demo.myshopify.com',
  sourceOrderId: 'order-1',
  amountMinor: 11000,
  currency: 'TWD',
  status: 'succeeded',
  transportVerified: true,
  parentTransactionId: 'capture-1',
  ...change,
});

test('full capture is verified but remains NEW and cannot fulfil', () => {
  const result = projectSettlementParents(order(), [capture()]);
  assert.equal(result.disposition, 'verified');
  assert.equal(result.payment, 'paid');
  assert.equal(result.omsStatus, 'NEW');
  assert.equal(result.fulfillmentAllowed, false);
  assert.deepEqual(result.totals, { capturedMinor: 51000, refundedMinor: 0, netPaidMinor: 51000 });
});

test('partial capture is kept separate from full payment', () => {
  const result = projectSettlementParents(order(), [capture({ amountMinor: 10000 })]);
  assert.equal(result.payment, 'partial');
  assert.equal(result.totals?.netPaidMinor, 10000);
});

test('partial and full refunds are derived from parent captures', () => {
  const partial = projectSettlementParents(order(), [capture(), refund()]);
  assert.equal(partial.payment, 'partially_refunded');
  assert.equal(partial.totals?.netPaidMinor, 40000);
  const full = projectSettlementParents(order(), [capture(), refund({ amountMinor: 51000 })]);
  assert.equal(full.payment, 'refunded');
  assert.equal(full.totals?.netPaidMinor, 0);
});

test('refund may arrive before its capture in the same verified snapshot', () => {
  const result = projectSettlementParents(order(), [refund(), capture()]);
  assert.equal(result.disposition, 'verified');
  assert.equal(result.payment, 'partially_refunded');
});

test('refund without a parent is blocked for review', () => {
  const result = projectSettlementParents(order(), [capture(), refund({ parentTransactionId: undefined })]);
  assert.equal(result.disposition, 'review');
  assert.equal(result.totals, null);
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_PARENT_MISSING'));
});

test('refund pointing to another refund is blocked', () => {
  const first = refund({ transactionId: 'refund-parent' });
  const result = projectSettlementParents(order(), [capture(), first,
    refund({ transactionId: 'refund-child', parentTransactionId: 'refund-parent' })]);
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_PARENT_NOT_CAPTURE'));
});

test('cumulative refunds cannot exceed their capture', () => {
  const result = projectSettlementParents(order(), [
    capture({ amountMinor: 10000 }),
    refund({ amountMinor: 6000 }),
    refund({ transactionId: 'refund-2', amountMinor: 5000 }),
  ]);
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_REFUND_EXCEEDS_CAPTURE'));
  assert.equal(result.points.shopping.state, 'blocked');
});

test('split captures cannot exceed the trusted order total', () => {
  const result = projectSettlementParents(order(), [
    capture({ amountMinor: 30000 }),
    capture({ transactionId: 'capture-2', amountMinor: 30000 }),
  ]);
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_CAPTURE_EXCEEDS_ORDER'));
});

for (const change of [
  { source: 'line' as const },
  { store: 'other.myshopify.com' },
  { sourceOrderId: 'order-2' },
]) {
  test(`transaction scope mismatch ${Object.keys(change)[0]} never updates this order`, () => {
    const result = projectSettlementParents(order(), [capture(change)]);
    assert.ok(result.issues.some((item) => item.code === 'PAYMENT_ORDER_MISMATCH'));
    assert.equal(result.totals, null);
  });
}

test('identical transaction redelivery is deduplicated', () => {
  const result = projectSettlementParents(order(), [capture(), capture()]);
  assert.equal(result.disposition, 'verified');
  assert.equal(result.totals?.capturedMinor, 51000);
});

test('same transaction ID with changed content is a conflict', () => {
  const result = projectSettlementParents(order(), [capture(), capture({ amountMinor: 50000 })]);
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_TRANSACTION_CONFLICT'));
  assert.equal(result.totals, null);
});

test('unverified, failed, non-TWD and malformed amounts are invalid', () => {
  const changes = [
    { transportVerified: false },
    { status: 'failed' },
    { currency: 'USD' },
    { amountMinor: 0 },
    { amountMinor: 1.5 },
  ];
  for (const change of changes) {
    const result = projectSettlementParents(order(), [{ ...capture(), ...change }]);
    assert.equal(result.disposition, 'review');
    assert.ok(result.issues.some((item) => item.code === 'PAYMENT_TRANSACTION_INVALID'));
  }
});

test('identity fields cannot participate in order or transaction matching', () => {
  const result = projectSettlementParents({ ...order(), phone: '0900000000' }, [capture()]);
  assert.equal(result.disposition, 'invalid');
  assert.ok(result.issues.some((item) => item.code === 'IDENTITY_FIELD_REJECTED'));
});

test('non-array transaction payload is rejected without throwing', () => {
  const result = projectSettlementParents(order(), null as unknown as readonly unknown[]);
  assert.equal(result.disposition, 'invalid');
  assert.ok(result.issues.some((item) => item.code === 'PAYMENT_TRANSACTION_INVALID'));
});

test('verified payment only creates a pending shopping points projection', () => {
  const result = projectSettlementParents(order({ omsStatus: 'REVIEW' }), [capture()]);
  assert.equal(result.omsStatus, 'REVIEW');
  assert.deepEqual(result.points.shopping, {
    state: 'pending_rule_review', basisMinor: 51000, delta: null,
  });
  assert.equal(result.points.refill.state, 'not_projected');
});

test('full refund creates a pending reversal, not an automatic points deduction', () => {
  const result = projectSettlementParents(order(), [capture(), refund({ amountMinor: 51000 })]);
  assert.deepEqual(result.points.shopping, {
    state: 'pending_reversal_review', basisMinor: 0, delta: null,
  });
});

test('empty settlement is unpaid and has no points action', () => {
  const result = projectSettlementParents(order(), []);
  assert.equal(result.payment, 'unpaid');
  assert.equal(result.points.shopping.state, 'not_applicable');
});

test('public projection exposes no source order or transaction identifiers', () => {
  const result = projectSettlementParents(order(), [capture(), refund()]);
  const raw = JSON.stringify(result);
  assert.doesNotMatch(raw, /order-1|capture-1|refund-1|demo\.myshopify\.com/);
});

test('projection does not mutate trusted input snapshots', () => {
  const sourceOrder = order();
  const sourceTransactions = [refund(), capture()];
  const before = JSON.stringify({ sourceOrder, sourceTransactions });
  projectSettlementParents(sourceOrder, sourceTransactions);
  assert.equal(JSON.stringify({ sourceOrder, sourceTransactions }), before);
});

test('every issue carries stable machine-readable review metadata', () => {
  const result = projectSettlementParents(order(), [refund({ parentTransactionId: 'missing' })]);
  const [first] = result.issues;
  assert.deepEqual(Object.keys(first).sort(),
    ['blocking', 'code', 'message', 'rulesVersion', 'severity', 'sourceField']);
  assert.equal(first.blocking, true);
  assert.equal(first.rulesVersion, 'w3-settlement-parent-v1');
});
