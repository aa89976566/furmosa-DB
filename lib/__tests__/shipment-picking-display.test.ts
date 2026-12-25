import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipmentPickingUnit, shipmentPickingTotal } from '../shipment-picking-display';

const item = { sku: 'PACK-A', quantity: 4, productName: '雞霸｜雞肉原味 雙片裝 50g・限量', weightGrams: 50, unit: 'g', notes: '50g／包，2片，首批限量100包' };
const source = [{ sku: 'PACK-A', quantity: 4 }];

test('limited double-piece pack snapshot and unique ordered count agree', () => {
  assert.equal(shipmentPickingUnit(item, source), '包');
  assert.equal(shipmentPickingUnit({ ...item, productName: '雞霸｜牛肉紫薯 雙片裝 50g・限量', notes: '牛肉、紫薯；50g／包，2片；首批限量100包' }, source), '包');
  assert.equal(shipmentPickingTotal([{ quantity: 4, pickingUnit: '包' }, { quantity: 4, pickingUnit: '包' }]), '共 8 包');
});
test('cannot infer unknown, ambiguous, or conflicting quantities and units', () => {
  assert.equal(shipmentPickingUnit(item), null);
  assert.equal(shipmentPickingUnit(item, [...source, ...source]), null);
  assert.equal(shipmentPickingUnit({ ...item, quantity: 200 }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, quantity: 75 }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: null }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: '20g／包，2片' }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: '50g／包，12片' }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, productName: '一般原味 50g' }, source), null);
  assert.equal(shipmentPickingUnit({ ...item, unit: '片' }, source), '片');
  assert.equal(shipmentPickingUnit({ ...item, unit: '包' }, source), '包');
});
test('legacy count units and mixed counts remain distinct', () => {
  assert.equal(shipmentPickingUnit({ productName: '一般商品', unit: '支' }), '支');
  assert.equal(shipmentPickingUnit({ productName: '一般商品', unit: '件' }), '件');
  assert.equal(shipmentPickingUnit({ productName: '一般重量商品', unit: 'g' }), null);
  assert.equal(shipmentPickingTotal([{ quantity: 4, pickingUnit: '包' }, { quantity: 2, pickingUnit: '支' }]), '共 4 包、2 支');
  assert.equal(shipmentPickingTotal([{ quantity: 1, pickingUnit: null }]), '共 1 項單位待確認');
});
