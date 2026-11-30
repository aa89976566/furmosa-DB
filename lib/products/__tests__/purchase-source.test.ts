import assert from 'node:assert/strict';
import test from 'node:test';
import { purchaseSource, resolvePurchaseSource } from '../purchase-source';

test('recognizes LINE and existing vendor product links without using the storefront link', () => {
  assert.deepEqual(purchaseSource('貨源：LINE（沐芽 MUYA）\n官網：https://furmosa.com/p'),
    { url: null, isLine: true });
  assert.deepEqual(purchaseSource('貨源連結：https://lin.ee/example'),
    { url: 'https://lin.ee/example', isLine: true });
  assert.equal(purchaseSource('蝦皮採購：https://shopee.tw/product/1/2').url,
    'https://shopee.tw/product/1/2');
});

test('uses a compatible vendor link and rejects unsafe or unrelated links', () => {
  assert.equal(resolvePurchaseSource('貨源：LINE', '貨源連結：https://lin.ee/example').url, 'https://lin.ee/example');
  assert.equal(resolvePurchaseSource('貨源：LINE', '貨源連結：https://shopee.tw/shop').url, null);
  assert.equal(purchaseSource('貨源連結：javascript:alert(1)').url, null);
  assert.equal(purchaseSource('貨源連結：https://lin.ee@other.example/').url, null);
});
