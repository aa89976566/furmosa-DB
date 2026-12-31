import assert from 'node:assert/strict';
import test from 'node:test';
import { catshomeDirectReviewIssue, catshomeShipmentHold, catshomeManualReviewSummary } from '../catshome-direct';
import {
  isOmsShipmentActionable,
  omsStatusForShipmentStatus,
  omsStatusLabel,
} from '../oms';

test('OMS shipment controls stay hidden until review creates the shipment', () => {
  for (const status of ['NEW', 'REVIEW', 'READY']) {
    assert.equal(isOmsShipmentActionable(status), false);
  }
  assert.equal(isOmsShipmentActionable('FULFILLMENT_PENDING'), true);
  assert.equal(isOmsShipmentActionable('FULFILLED'), true);
  assert.equal(isOmsShipmentActionable(null), false);
});

test('shipment handoff updates the OMS work state', () => {
  assert.equal(omsStatusForShipmentStatus('pending'), 'FULFILLMENT_PENDING');
  assert.equal(omsStatusForShipmentStatus('packed'), 'FULFILLMENT_PENDING');
  assert.equal(omsStatusForShipmentStatus('shipped'), 'FULFILLED');
  assert.equal(omsStatusForShipmentStatus('delivered'), 'FULFILLED');
  assert.equal(omsStatusForShipmentStatus('received'), 'FULFILLED');
  assert.equal(omsStatusForShipmentStatus('cancelled'), null);
});

test('OMS shipment gate has an operator-facing label', () => {
  assert.equal(omsStatusLabel('REVIEW'), '待審核');
  assert.equal(omsStatusLabel('unexpected'), 'OMS 訂單');
});


test('existing Shopify shipment with either Cat’s Home variant cannot be printed or whole-order updated', () => {
  for (const variant_id of ['68622234321273', '68622234354041']) {
    const shopifySnapshot = { schemaVersion: 1, order: { line_items: [{ variant_id }, { variant_id: '123456' }] } };
    const hold = catshomeShipmentHold({ source: 'shopify', omsStatus: 'FULFILLMENT_PENDING', shopifySnapshot });
    assert.match(hold ?? '', /混單/);
    assert.match(hold ?? '', /不得列印揀貨單或變更狀態（包括取消）/);
    assert.ok(catshomeDirectReviewIssue(shopifySnapshot));
  }
});

test('direct hold recognizes mapped product when old snapshot omits variants, without blocking ordinary or legacy orders', () => {
  const cat = { productId: '3dfdef78-57e2-4753-9fb4-645393800c2d' };
  const ordinary = { productId: 'other' };
  const old = { source: 'shopify', omsStatus: 'FULFILLMENT_PENDING', shopifySnapshot: null, items: [cat, ordinary] };
  assert.match(catshomeShipmentHold(old, [ordinary]) ?? '', /混單/);
  assert.match(catshomeShipmentHold({ source: 'shopify', shopifySnapshot: {} }, [cat]) ?? '', /廠商直寄/);
  assert.equal(catshomeShipmentHold({ source: 'shopify', shopifySnapshot: { order: { line_items: [{ title: '貓的娘家', variant_id: '111' }] } } }, [ordinary]), null);
  assert.equal(catshomeShipmentHold({ source: 'manual' }, [ordinary]), null);
  assert.equal(catshomeShipmentHold(null, [ordinary]), null);
});


test('manual source checklist separates the two exact variants without including fee or using the order address', () => {
  const snapshot = { schemaVersion: 1, order: {
    financial_status: 'paid', shipping_address: { address1: 'not a group address' },
    line_items: [
      { id: '101', variant_id: '68622234321273', title: 'wrong title', quantity: 2, requires_shipping: true },
      { id: '102', variant_id: '68622234354041', quantity: 1, requires_shipping: true },
      { id: '103', variant_id: '12345', title: '一般品項', quantity: 4, requires_shipping: true },
      { id: '104', variant_id: '64947813745017', quantity: 1 },
    ],
  } };
  const plan = catshomeManualReviewSummary(snapshot)!;
  assert.deepEqual(plan.direct.map(row => [row.sourceLineId, row.label, row.quantity]), [
    ['101', '貓的娘家｜3包（6L×3）', 2],
    ['102', '貓的娘家｜6包（6L×6）', 1],
  ]);
  assert.deepEqual(plan.other.map(row => [row.sourceLineId, row.quantity]), [['103', 4]]);
  assert.deepEqual(plan.unresolved, []);
  assert.equal(plan.sourcePaid, true);
  assert.equal(plan.requiresShopifyGroupVerification, true);
  assert.doesNotMatch(JSON.stringify(plan), /not a group address/);
});

test('manual source checklist visibly quarantines duplicate, missing or nonphysical lines', () => {
  const plan = catshomeManualReviewSummary({ schemaVersion: 1, order: {
    financial_status: 'pending', cancelled_at: '2026-12-30T00:00:00Z',
    line_items: [
      { id: '1', variant_id: '68622234321273', quantity: 1 },
      { id: '1', variant_id: '12345', quantity: 1 },
      { id: '2', variant_id: '68622234354041', quantity: -1 },
      { id: '3', title: '貓的娘家', quantity: 1 },
      { id: '4', variant_id: '99999', quantity: 1, requires_shipping: false },
      { variant_id: '88888', quantity: 1 },
    ],
  } })!;
  assert.equal(plan.sourcePaid, false);
  assert.equal(plan.sourceCancelled, true);
  assert.equal(plan.direct.length, 0);
  assert.equal(plan.other.length, 0);
  assert.equal(plan.unresolved.length, 6);
  assert.equal(plan.requiresShopifyGroupVerification, true);
});

test('manual source checklist does not infer vendor identity by title or change ordinary and old order behavior', () => {
  const ordinary = { schemaVersion: 1, order: { line_items: [{ id: '1', variant_id: '12345', title: '貓的娘家', quantity: 1 }] } };
  assert.equal(catshomeManualReviewSummary(ordinary), null);
  const old = catshomeManualReviewSummary(ordinary, true)!;
  assert.equal(old.hasDirect, false);
  assert.equal(old.direct.length, 0);
  assert.equal(old.other.length, 0);
  assert.equal(old.unresolved.length, 1);
  assert.equal(catshomeManualReviewSummary(null), null);
  assert.equal(catshomeManualReviewSummary(null, true)?.requiresShopifyGroupVerification, true);
});

test('exact mapped direct product cannot be picked through a manual or orphan shipment', () => {
  const cat = { productId: '3dfdef78-57e2-4753-9fb4-645393800c2d' };
  const other = { productId: 'other' };
  assert.match(catshomeShipmentHold({ source: 'manual', items: [cat, other] }) ?? '', /混單/);
  assert.match(catshomeShipmentHold({ source: 'consignment' }, [cat]) ?? '', /廠商直寄/);
  assert.match(catshomeShipmentHold(null, [cat]) ?? '', /廠商直寄/);
  assert.equal(catshomeShipmentHold({ source: 'manual' }, [other]), null);
});
