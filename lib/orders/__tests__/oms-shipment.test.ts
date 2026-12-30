import assert from 'node:assert/strict';
import test from 'node:test';
import { catshomeDirectReviewIssue, catshomeShipmentHold } from '../catshome-direct';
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
  assert.equal(catshomeShipmentHold(null, [cat]), null);
});
