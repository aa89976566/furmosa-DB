import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linePeers, mainIncoming, restockGap } from '../restock-card';
import type { InventoryRow } from '../workbench';

test('main warehouse counts only outstanding units and deduplicates partial receipts',()=>{
  const receipt = {id:'r',purchaseOrderId:'o',items:[{sourceOrderItemId:'l',productId:'p',quantityGrams:3}]};
  const order = { id:'o',warehouse:{code:'WH-MAIN'},receipts:[receipt],receipt,
    items:[{id:'l',productId:'p',productName:'鵪鶉',quantityGrams:5,unit:'隻'}] };
  const incoming = mainIncoming([order,{...order,warehouse:{code:'OTHER'}}]);
  assert.equal(incoming('p','隻'),2);
  assert.equal(incoming('p','g'),null);
  assert.equal(incoming('other','g'),0);
});

test('unknown or uncounted stock cannot produce a recommendation',()=>{
  const row = {canCount:true,quantity:5,reorderPoint:10,lastCountedAt:'2026-10-01',hqSku:'FUR-0031'} as InventoryRow;
  assert.equal(restockGap(row,2),3);
  assert.equal(restockGap(row,8),0);
  assert.equal(restockGap(row,null),null);
  assert.equal(restockGap({...row,lastCountedAt:null},0),null);
  assert.equal(restockGap({...row,quantity:-1},0),null);
});

test('只有備庫商品按補貨點估算，已設進貨規格者由合併叫貨換算', () => {
  const row = { id: 'item', vendorId: 'vendor', supplyMode: 'stock', canCount: true, quantity: 5,
    reorderPoint: 10, lastCountedAt: '2026-10-01', hqSku: 'FUR-0031' } as InventoryRow;
  const info = { isLine: true, url: null, purchasable: true, incoming: 2 };
  for (const supplyMode of ['order','direct','make','unknown'] as const) {
    assert.equal(restockGap({ ...row, supplyMode }, 2), null);
  }
  const other = { ...row, id: 'b' };
  assert.deepEqual(linePeers(row, [row, other], { item: info, b: info }), [other]);
  assert.deepEqual(linePeers(row, [row, other], { item: info, b: { ...info,
    rule: { unit: 'g', minimum: 1000, step: 100, packGrams: null } } }), []);
});
