import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lineKey, nextStage, progress, purchaseAccess, purchaseInfo, stage } from '../purchase-progress';

const vendor = { name: '供應商', status: 'active', notes: '貨源：https://example.org/catalog' };
const tier = { id: 'A', variantName: '十支', shopifySku: 'DUCK-10', status: 'active', cost: 250, unit: '隻', unitQty: 10, weightGrams: null };
const product = { notes: '貨源連結：https://example.org/item', vendor, priceTiers: [tier] };
it('uses the exact tier cost and direct URL', () => {
  const info = purchaseInfo(product, 'A');
  assert.equal(info.cost, 250);
  assert.equal(info.url, 'https://example.org/item');
  assert.match(info.spec, /10隻/);
});
it('does not silently treat vendor contacts as product links', () => {
  const info = purchaseInfo({ ...product, notes: '貨源：javascript:bad' }, 'A');
  assert.equal(info.url, null);
  assert.equal(info.contact, 'https://example.org/catalog');
});
it('legacy lines without tier and archived tiers never inherit costs', () => {
  assert.equal(purchaseInfo(product, null).cost, null);
  assert.equal(purchaseInfo(product, 'B').cost, null);
  for (const patch of [{status:'archived'}, {cost:0}, {cost:null}]) {
    assert.equal(purchaseInfo({...product, priceTiers:[{...tier,...patch}]}, 'A').cost, null);
  }
});
it('keeps missing supplier visible without hiding a direct link', () => {
  const info = purchaseInfo({...product, vendor:null}, 'A');
  assert.equal(info.vendor, '供應商待確認');
  assert.ok(info.url);
});
it('rejects stale duplicate clicks and invalid jumps', () => {
  assert.equal(nextStage(null, '', 'received'), undefined);
  assert.equal(nextStage(null, '', 'needed'), 'needed');
  assert.equal(nextStage({id:'1',newStatus:'needed'}, '', 'bought'), undefined);
  assert.equal(nextStage({id:'1',newStatus:'needed'}, '1', 'bought'), 'bought');
  assert.equal(nextStage({id:'2',newStatus:'bought'}, '2', 'received'), 'received');
  assert.equal(nextStage(null, '', 'skip'), 'skip');
});
it('does not reuse progress after quantity or tier changes', () => {
  const item = {id:'line',productId:'p',variantKey:'a',quantity:1};
  assert.equal(lineKey(item), lineKey({...item}));
  assert.notEqual(lineKey(item), lineKey({...item,quantity:2}));
  assert.notEqual(lineKey(item), lineKey({...item,variantKey:'b'}));
});
it('restricts progress to HQ roles and keeps the manager distinction', () => {
  assert.equal(purchaseAccess('admin'), 'manager');
  for (const role of ['warehouse', 'inventory_reviewer']) assert.equal(purchaseAccess(role), 'operator');
  for (const role of [undefined, null, '', 'sales', 'Admin']) assert.equal(purchaseAccess(role), null);
});
it('keeps LINE as a contact only and separates it from an item URL', () => {
  const notes = '貨源連結：https://lin.ee/sample';
  const line = purchaseInfo({ ...product, notes }, 'A');
  assert.equal(line.isLine, true);
  assert.equal(line.url, null);
  assert.equal(line.contact, 'https://lin.ee/sample');
  const both = purchaseInfo({ ...product, vendor: { ...vendor, notes } }, 'A');
  assert.equal(both.isLine, true);
  assert.equal(both.url, 'https://example.org/item');
  assert.equal(both.contact, 'https://lin.ee/sample');
  assert.equal(purchaseInfo({ ...product, vendor: { ...vendor, status: 'archived' } }, 'A').contact, null);
  assert.equal(purchaseInfo({ ...product, priceTiers: [{ ...tier, cost: undefined }] }, 'A').cost, null);
});
it('keeps the existing order flow and allows stock replenishment or skipping', () => {
  for (const mode of ['unknown', 'stock', 'order'] as const) {
    assert.equal(nextStage(null, '', 'needed', mode), 'needed');
    assert.equal(nextStage(null, '', 'skip', mode), 'skip');
    assert.equal(nextStage(null, '', 'notified', mode), undefined);
    assert.equal(nextStage(null, '', 'making', mode), undefined);
    assert.equal(progress(mode, 'received').closed, true);
    assert.equal(progress(mode, 'skip').closed, true);
  }
  assert.equal(progress('stock', 'check').actions[0].value, 'skip');
  assert.equal(stage('constructor'), 'check');
});
it('gives direct shipping and production separate reversible sequences with no skipped steps', () => {
  for (const [mode, first, last] of [['direct', 'notified', 'dispatched'], ['make', 'making', 'made']] as const) {
    assert.equal(nextStage(null, '', first, mode), first);
    for (const bad of [last, 'received', 'needed', 'skip', 'shipped']) {
      assert.equal(nextStage(null, '', bad, mode), undefined);
    }
    const active = { id: '1', newStatus: first };
    assert.equal(nextStage(active, '1', last, mode), last);
    assert.equal(nextStage(active, '0', last, mode), undefined);
    assert.equal(nextStage(active, '1', 'check', mode), 'check');
    assert.equal(nextStage({ id: '2', newStatus: last }, '2', first, mode), first);
    assert.equal(progress(mode, first).closed, false);
    assert.equal(progress(mode, last).closed, true);
  }
});
it('reopens incompatible history for review without silently moving to a new workflow', () => {
  const old = { id: '1', newStatus: 'received' };
  assert.equal(progress('direct', 'received').changed, true);
  assert.equal(progress('direct', 'received').closed, false);
  assert.equal(nextStage(old, '1', 'notified', 'direct'), undefined);
  assert.equal(nextStage(old, '1', 'check', 'direct'), 'check');
  assert.equal(nextStage({ id: '2', newStatus: 'notified' }, '2', 'made', 'make'), undefined);
});
