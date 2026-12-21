import test from 'node:test';
import assert from 'node:assert/strict';
import { healthEdit } from '../health-edit';
import { needsShipmentCheck } from '../../orders/queue-check';

test('局部編輯保留其他欄位與備註', () => {
  const form = new FormData();
  form.set('url', 'https://shop.example/item');
  assert.deepEqual(healthEdit(form, '備註\n貨源連結：https://shop.example/old', false), {
    notes: '貨源連結：https://shop.example/item\n備註',
  });
  form.set('url', 'javascript:alert(1)');
  assert.throws(() => healthEdit(form, null, true));
});
test('規格、負值及小數精度防護', () => {
  const form = new FormData();
  form.set('price', '129.50');
  assert.deepEqual(healthEdit(form, null, true), { price: 129.5 });
  assert.throws(() => healthEdit(form, null, false));
  for (const cost of ['-2', '0', 'NaN', '3.111', 'Infinity']) {
    form.set('cost', cost);
    assert.throws(() => healthEdit(form, null, true));
  }
});
test('舊訂單不依賴 OMS，待審或庫存問題仍要核對', () => {
  const order = { paymentStatus: 'paid', omsStatus: null };
  assert.equal(needsShipmentCheck({ order }), false);
  assert.equal(needsShipmentCheck({ order, paymentReviewHold: true }), true);
  assert.equal(needsShipmentCheck({ order, inventoryWarnings: ['庫存不足'] }), true);
  assert.equal(needsShipmentCheck({ order: { ...order, omsStatus: 'REVIEW' } }), true);
  assert.equal(needsShipmentCheck({ order: { ...order, paymentStatus: 'unpaid' } }), true);
  assert.equal(needsShipmentCheck({ order: null }), true);
});

test('換網頁時保留原 LINE，更新 LINE 時也保留網頁與進貨設定', () => {
  const form = new FormData();
  form.set('url', 'https://example.org/new');
  const notes = '[HQ叫貨] line\n[HQ進貨] g 1000 - -\n貨源連結：https://lin.ee/sample\n採購連結：https://example.org/ref\n其他備註';
  const page = healthEdit(form, notes, false).notes!;
  assert.match(page, /lin\.ee\/sample/);
  assert.doesNotMatch(page, /example\.org\/ref/);
  form.set('url', 'https://lin.ee/new');
  const line = healthEdit(form, page, false).notes!;
  assert.doesNotMatch(line, /lin\.ee\/sample/);
  assert.match(line, /example\.org\/new/);
  assert.match(line, /\[HQ進貨\] g 1000 - -/);
  assert.match(line, /其他備註/);
});
