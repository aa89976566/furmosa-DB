import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shipmentPickingUnit, shipmentPickingTotal } from '../shipment-picking-display';

const item = { productName: '嚎大大雞霸｜雞肉原味 雙片裝 50g・限量', weightGrams: 50, unit: 'g', notes: '50g／包，2片，首批限量100包' };

test('limited double-piece pack snapshot supplies the count unit, not grams', () => {
  assert.equal(shipmentPickingUnit(item), '包');
  assert.equal(shipmentPickingUnit({ ...item, productName: '嚎大大雞霸｜牛肉紫薯 雙片裝 50g・限量', notes: '牛肉、紫薯；50g／包，2片；首批限量100包' }), '包');
  assert.equal(shipmentPickingTotal([{ quantity: 4, pickingUnit: '包' }, { quantity: 4, pickingUnit: '包' }]), '共 8 包');
});
test('unknown, conflicting and ordinary weighed products never infer a pack', () => {
  assert.equal(shipmentPickingUnit({ ...item, notes: null }), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: '20g／包，2片' }), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: '50g／包，12片' }), null);
  assert.equal(shipmentPickingUnit({ ...item, productName: '一般原味 50g' }), null);
  assert.equal(shipmentPickingUnit({ ...item, notes: '50g／包，2片', unit: '片' }), '片');
});
test('legacy count units and mixed counts remain distinct', () => {
  assert.equal(shipmentPickingUnit({ productName: '一般商品', unit: '支' }), '支');
  assert.equal(shipmentPickingUnit({ productName: '一般商品', unit: '件' }), '件');
  assert.equal(shipmentPickingUnit({ productName: '一般重量商品', unit: 'g' }), null);
  assert.equal(shipmentPickingTotal([{ quantity: 4, pickingUnit: '包' }, { quantity: 2, pickingUnit: '支' }]), '總數量 6');
  assert.equal(shipmentPickingTotal([{ quantity: 1, pickingUnit: null }]), '總數量 1');
});
