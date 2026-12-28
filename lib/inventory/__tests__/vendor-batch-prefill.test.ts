import assert from 'node:assert/strict';
import test from 'node:test';
import { vendorBatchPrefill } from '../vendor-batch-prefill';
import type { VendorBatch } from '../vendor-batches';

const stock = { id: 'a', vendorId: 'v', sku: 'A', unit: 'g', notes: '[HQ供貨] stock' };
const order = { ...stock, id: 'b', sku: 'B', unit: '隻', notes: '[HQ供貨] order' };
const line = { productId: 'a', name: '雞肉丁', unit: '袋', quantity: 3, shipped: 2, received: 1,
  rule: { unit: '袋', minimum: 1, step: 1, packGrams: 500 } };
const second = { ...line, productId: 'b', name: '鵪鶉', unit: '箱', quantity: 2,
  rule: { ...line.rule, unit: '箱', packGrams: null, contents: { unit: '隻', quantity: 12 } } };
const batch: VendorBatch = { id: 'batch', number: 'PO-1', revision: 'v1', created: new Date().toISOString(),
  orderUrl: null, dispatchUrl: null, direct: false, vendorId: 'v', events: [], items: [line, second] };

test('依叫貨快照換算整批，不採用新包裝或已收數量，順序依批次', () => {
  const changed = { ...stock, notes: '[HQ供貨] stock\n[HQ進貨] 袋 1 1 800' };
  assert.deepEqual(vendorBatchPrefill(batch, [order, changed]), { items: [
    { productId: 'a', quantity: 1500 }, { productId: 'b', quantity: 24 },
  ] });
  assert.deepEqual(vendorBatchPrefill({ ...batch, items: [{ ...line, unit: 'g', rule: undefined }] }, [stock]),
    { items: [{ productId: 'a', quantity: 3 }] });
});

test('直寄、現做、停用、換廠、不明商品或非標準商品不得轉入主倉，任一異常整批停止', () => {
  for (const product of [
    { ...order, notes: '[HQ供貨] direct' }, { ...order, notes: '[HQ供貨] make' }, { ...order, notes: '' },
    { ...order, status: 'draft' }, { ...order, status: 'inactive' }, { ...order, productCategory: 'JAR_EXCHANGE' },
    { ...order, vendorId: 'else' }, { ...order, unit: '瓶' }, { ...order, id: 'c' }, { ...order, sku: 'FUR-0001' },
  ]) assert.ok('error' in vendorBatchPrefill(batch, [stock, product]));
  assert.ok('error' in vendorBatchPrefill({ ...batch, direct: true }, [stock, order]));
  assert.ok('error' in vendorBatchPrefill({ ...batch, items: [line, line] }, [stock, order]));
});

test('拒絕缺少換算、公克與隻混用、錯誤進貨規格和溢位', () => {
  for (const bad of [
    { ...line, rule: undefined }, { ...line, rule: second.rule }, { ...line, quantity: -1 },
    { ...line, quantity: 2147483647 }, { ...line, quantity: 0.1 },
    { ...second, rule: { ...second.rule, contents: { unit: '件', quantity: 1 } } },
  ]) assert.ok('error' in vendorBatchPrefill({ ...batch, items: [bad] }, [stock, order]));
});

test('整箱叫貨依原箱入數換算為瓶，不因新規格改變', () => {
  const box = { ...second, rule: { ...second.rule, contents: { unit: '瓶', quantity: 12 } } };
  const bottle = { ...order, unit: '瓶', notes: '[HQ供貨] order\n[HQ進貨] 箱 1 1 - 瓶 20' };
  assert.deepEqual(vendorBatchPrefill({ ...batch, items: [box] }, [bottle]), {
    items: [{ productId: bottle.id, quantity: 24 }],
  });
});

test('共用其他庫存、依規格庫存與組合商品不可直接入主商品庫存', () => {
  for (const product of [{ ...stock, inventorySourceProductId: 'other' }, { ...stock, priceTiers: [{ id: 'tier' }] }]) {
    assert.ok('error' in vendorBatchPrefill(batch, [product, order]));
  }
});
