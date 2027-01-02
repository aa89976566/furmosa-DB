import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catshomeReviewKey, catshomeReviewStillCurrent, type CatshomeReviewSnapshot } from '../catshome-review-consistency';

function fixture(): CatshomeReviewSnapshot {
  return {
    id: 'synthetic-order-a',
    updatedAt: new Date('2027-01-01T10:00:00Z'),
    shopifySourceUpdatedAt: new Date('2027-01-01T09:00:00Z'),
    externalStore: 'synthetic-test-store',
    externalOrderId: '1001',
    shopifySnapshot: { schemaVersion: 1, order: { id: '1001', line_items: [
      { id: '2001', variant_id: '68622234321273', quantity: 1 },
      { id: '2002', variant_id: '3001', quantity: 2 },
    ] } },
    deletedAt: null, archivedAt: null, status: 'confirmed',
  };
}
test('exact separately loaded synthetic order and version stay current', () => {
  const before = fixture(), after = fixture();
  assert.equal(catshomeReviewKey(before), catshomeReviewKey(after));
  assert.equal(catshomeReviewStillCurrent(before, after), true);
  assert.equal(catshomeReviewStillCurrent(before, null), false);
});
test('different order or a change to either version invalidates the displayed review', () => {
  const before = fixture();
  for (const change of [
    { id: 'synthetic-order-b' },
    { updatedAt: new Date('2027-01-01T10:00:01Z') },
    { shopifySourceUpdatedAt: new Date('2027-01-01T09:00:01Z') },
  ]) {
    const after = { ...fixture(), ...change };
    assert.notEqual(catshomeReviewKey(before), catshomeReviewKey(after));
    assert.equal(catshomeReviewStillCurrent(before, after), false);
  }
});
test('cancelled, archived, deleted or invalid source versions deny review', () => {
  const before = fixture();
  for (const change of [
    { status: 'cancelled' },
    { archivedAt: new Date() },
    { deletedAt: new Date() },
    { shopifySourceUpdatedAt: null },
    { updatedAt: new Date('invalid') },
    { externalOrderId: null },
  ]) {
    const after = { ...fixture(), ...change };
    assert.equal(catshomeReviewKey(after), null);
    assert.equal(catshomeReviewStillCurrent(before, after), false);
  }
});
test('even if both timestamps are unchanged, source identity or mixed lines changing invalidates review', () => {
  const before = fixture();
  for (const change of [
    { externalStore: 'synthetic-other-store' },
    { externalOrderId: '1002' },
    { status: 'shipped' },
    { shopifySnapshot: { schemaVersion: 2, order: { id: '1001' } } },
  ]) {
    const after = { ...fixture(), ...change };
    assert.equal(catshomeReviewKey(after), catshomeReviewKey(before));
    assert.equal(catshomeReviewStillCurrent(before, after), false);
  }
});
