import { it } from 'node:test';
import assert from 'node:assert/strict';
import { lineKey, nextStage, purchaseInfo } from '../purchase-progress';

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
