import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posRestockProgressStatusLabel } from '../restock-progress-status.ts';

test('POS preview and POS progress keep existing merchant labels', () => {
  assert.equal(posRestockProgressStatusLabel('submitted'), '公司確認中');
  assert.equal(posRestockProgressStatusLabel('under_review'), '公司確認中');
  assert.equal(posRestockProgressStatusLabel('rejected'), '需要調整');
  assert.equal(posRestockProgressStatusLabel('cancelled'), '已取消');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'pending'), '等待備貨');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'packed'), '已備妥');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'shipped'), '運送中');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'delivered'), '待確認收貨');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'received'), '已收貨');
  assert.equal(posRestockProgressStatusLabel('converted_to_shipment', 'cancelled'), '已取消');
});
