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
  assert.equal(info.missingSource, true);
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

it('accepts LINE ordering without inventing a URL or overriding product links', () => {
  const supplier = { ...vendor, notes: '備註\n貨源：LINE' };
  const item = { ...product, vendor: supplier, notes: null };
  const info = purchaseInfo(item, 'A');
  assert.equal(info.isLine, true);
  assert.equal(info.missingSource, false);
  assert.equal(info.contact, null);
  assert.equal(info.url, null);
  assert.equal(purchaseInfo({ ...product, vendor: supplier }, 'A').isLine, false);
  assert.equal(purchaseInfo({ ...item, vendor: { ...supplier, status: 'inactive' } }, 'A').missingSource, true);
});

it('keeps a supplier LINE contact when a product specifies LINE', () => {
  const info = purchaseInfo({ ...product, notes: '貨源：LINE',
    vendor: { ...vendor, notes: '貨源：https://lin.ee/example' } }, 'A');
  assert.equal(info.contact, 'https://lin.ee/example');
  assert.equal(info.missingSource, false);
});
