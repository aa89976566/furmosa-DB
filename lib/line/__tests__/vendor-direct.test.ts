import assert from 'node:assert/strict';
import test from 'node:test';
import type { LineShopProduct } from '../shop-catalog';
import { CATSHOME_PRODUCT_ID, isVendorDirectVariantId, vendorDirectWebsitePath, vendorDirectWebsiteProducts } from '../vendor-direct';
import { buildShopProductMessages } from '../shop-flex';
const product: LineShopProduct = {
  id: CATSHOME_PRODUCT_ID, title: '貓的娘家｜天然豆腐貓砂 6L', handle: 'catshome-natural-tofu-litter',
  productType: '貓砂', tags: ['fm-kind-care'], imageUrl: null,
  variantId: '68622234321273', variantTitle: '3入', price: 599, available: true,
  variants: [
    {id:'68622234321273', title:'3入', price:599, available:true},
    {id:'68622234354041', title:'6入', price:999, available:true},
  ],
};
test('both exact supplier variants use website-only checkout, never postback', () => {
  const cards = vendorDirectWebsiteProducts(product);
  assert.deepEqual(cards.map(p => [p.variantTitle,p.price,p.websiteOnly]), [['3入',599,true],['6入',999,true]]);
  const messages = buildShopProductMessages('lifestyle',cards);
  const json = JSON.stringify(messages);
  for (const variant of product.variants!) {
    assert.equal(isVendorDirectVariantId(variant.id),true);
    assert.equal(vendorDirectWebsitePath(variant.id), '/products/catshome-natural-tofu-litter?variant='+variant.id);
    assert.ok(json.includes('https://furmosa.com/products/catshome-natural-tofu-litter?variant='+variant.id));
    assert.ok(!json.includes('/cart/'+variant.id));
  }
  assert.ok(json.includes('台灣本島宅配免運'));
  assert.ok(json.includes('到官網選購'));
  assert.ok(!json.includes('/cart/'));
  assert.ok(!json.includes('jd=shop_add'));
  assert.ok(!json.includes('jd=shop_product'));
});
test('unavailable or unknown variants do not become website cards', () => {
  assert.equal(vendorDirectWebsiteProducts({...product,variants:product.variants!.map(v=>({...v,available:false}))}).length,0);
  assert.equal(vendorDirectWebsiteProducts({...product,id:'123'}).length,0);
  assert.equal(isVendorDirectVariantId('123'),false);
  assert.equal(vendorDirectWebsitePath('123'),null);
});
