import assert from 'node:assert/strict';
import test from 'node:test';
import type { LineShopProduct } from '../shop-catalog';
import { CATSHOME_PRODUCT_ID, CATSHOME_APPROVED_IMAGE, catshomeNativeCartProducts, catshomeNativeCartTestEnabled, isVendorDirectVariantId, vendorDirectWebsitePath, vendorDirectWebsiteProducts, vendorDirectApprovedImage } from '../vendor-direct';
import { buildShopProductDetailMessages, buildShopProductMessages } from '../shop-flex';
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
  assert.ok(!json.includes('LINE 內選購'));
  assert.ok(json.includes('前往官網選購'));
  assert.ok(!json.includes('與聊天購物車分開'));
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

// Use the explicitly approved pack rather than arbitrary catalog media; preserve ordinary cards.
test('direct supplier cards use only the authorized pack in all supported categories; ordinary card retains native cart and adds external website route', () => {
  const unapprovedImage = 'https://example.invalid/vendor-photo.png';
  const ordinaryImage = 'https://example.invalid/ordinary-photo.png';
  const direct = vendorDirectWebsiteProducts({...product, imageUrl: unapprovedImage});
  const ordinary: LineShopProduct = {
    ...product, id: '123', title: '測試一般商品', handle: 'ordinary-fixture',
    variantId: '456', variantTitle: '單一規格', imageUrl: ordinaryImage,
    variants: [{id: '456', title: '單一規格', price: 99, available: true}], price: 99, websiteOnly: false,
  };
  for (const category of ['all', 'lifestyle', 'care'] as const) {
    const flex = buildShopProductMessages(category, [...direct, ordinary]).find(m => m.type === 'flex');
    assert.ok(flex);
    assert.equal(flex.contents.type, 'carousel');
    const bubbles = flex.contents.contents as Array<Record<string, unknown>>;
    assert.equal(bubbles.length, 4);
    for (const [i, variant] of product.variants!.entries()) {
      const card = bubbles[i];
      assert.equal((card.hero as {url?: string} | undefined)?.url, CATSHOME_APPROVED_IMAGE, `${category}: only the approved supplier image may appear`);
      const json = JSON.stringify(card);
      const path = 'https://furmosa.com/products/catshome-natural-tofu-litter?variant='+variant.id;
      const footer = card.footer as { contents: Array<{action: {label: string; uri: string; type: string}}> };
      assert.deepEqual(footer.contents.map(item=>item.action), [
        { type: 'uri', label: '前往官網選購', uri: path + '&openExternalBrowser=1' },
      ]);
      assert.ok(json.includes(path));
      assert.ok(json.includes('台灣本島宅配免運'));
      assert.ok(!json.includes(unapprovedImage));
      assert.ok(!json.includes('/cart/'));
      assert.ok(!json.includes('jd=shop_add'));
      assert.ok(!json.includes('jd=shop_product'));
    }
    const ordinaryCard = JSON.stringify(bubbles[2]);
    assert.ok(ordinaryCard.includes(ordinaryImage));
    assert.ok(ordinaryCard.includes('jd=shop_product'));
    assert.ok(ordinaryCard.includes('jd=shop_add'));
    assert.ok(ordinaryCard.includes('https://furmosa.com/products/ordinary-fixture?variant=456&openExternalBrowser=1'));
  }
});

test('approved pack is restricted to exact product and two verified variant IDs', () => {
  assert.equal(vendorDirectApprovedImage(product), CATSHOME_APPROVED_IMAGE);
  assert.equal(vendorDirectApprovedImage({...product, id: '123'}), null);
  assert.equal(vendorDirectApprovedImage({...product, variantId: '123'}), null);
});

test('stale detail entry never adds a direct supplier variant to the native LINE cart', () => {
  for (const card of vendorDirectWebsiteProducts(product)) {
    const raw = JSON.stringify(buildShopProductDetailMessages({...card, imageUrl: 'https://example.invalid/unapproved.jpg'}, 'care'));
    assert.ok(raw.includes(CATSHOME_APPROVED_IMAGE));
    assert.ok(!raw.includes('LINE 內選購'));
    assert.ok(raw.includes('openExternalBrowser=1'));
    assert.ok(!raw.includes('與聊天購物車分開'));
    assert.ok(!raw.includes('jd=shop_add'));
    assert.ok(!raw.includes('unapproved.jpg'));
    const unavailable = JSON.stringify(buildShopProductDetailMessages({...card, available:false}, 'care'));
    assert.ok(unavailable.includes('查看到貨狀態'));
    assert.ok(!unavailable.includes('LINE 內選購'));
    assert.ok(!unavailable.includes('jd=shop_add'));
  }
});

const isolated = {
  CI: 'true', NODE_ENV: 'test', CATSHOME_NATIVE_CART_TEST_MODE: 'true',
  DATABASE_URL: 'postgresql://ci:fixture@127.0.0.1:5432/ci',
};
test('native cart test eligibility fails closed outside isolated CI', () => {
  assert.equal(catshomeNativeCartTestEnabled(isolated), true);
  for (const change of [{CI:'false'}, {NODE_ENV:'production'}, {CATSHOME_NATIVE_CART_TEST_MODE:'false'},
    {DATABASE_URL:'postgresql://ci:fixture@prod.example/ci'}, {DATABASE_URL:'postgresql://ci:fixture@localhost/prod'},
    {DATABASE_URL:'postgresql://admin:fixture@localhost/ci'}, {RAILWAY_ENVIRONMENT_NAME:'production'}, {VERCEL_ENV:'production'}]) {
    assert.equal(catshomeNativeCartTestEnabled({...isolated,...change}),false);
  }
  assert.equal(catshomeNativeCartTestEnabled({}),false);
});
test('native test cards send an actual shop_add postback for each exact variant; official site is separate', () => {
  const ready = new Set(product.variants!.map(v => v.id));
  const cards = catshomeNativeCartProducts(product, ready, isolated);
  assert.deepEqual(cards.map(v=>[v.variantId,v.price,v.websiteOnly,v.nativeLineCart]),
    [['68622234321273',599,false,true],['68622234354041',999,false,true]]);
  const message = buildShopProductMessages('care',cards).find(m=>m.type==='flex');
  assert.ok(message);
  const bubbles = message.contents.contents as Array<{hero:{action:{type:string;data:string}};footer:{contents:Array<{action: {type:string;data?:string;uri?:string;label:string}}>}}>;
  for (const [i,card] of cards.entries()) {
    const actions = bubbles[i].footer.contents.map(x=>x.action);
    assert.equal(actions[0].type,'postback');
    assert.equal(actions[0].data,'jd=shop_add&variant='+card.variantId+'&category=care');
    assert.equal(actions[0].uri,undefined);
    assert.equal(actions[1].type,'uri');
    assert.equal(actions[1].uri,'https://furmosa.com/products/catshome-natural-tofu-litter?variant='+card.variantId+'&openExternalBrowser=1');
    assert.equal(bubbles[i].hero.action.type,'postback');
    assert.equal(bubbles[i].hero.action.data,'jd=shop_product&variant='+card.variantId+'&category=care');
    const detail=JSON.stringify(buildShopProductDetailMessages(card,'care'));
    assert.ok(detail.includes('jd=shop_add&variant='+card.variantId+'&category=care'));
    assert.ok(!JSON.stringify(buildShopProductDetailMessages({...card,available:false},'care')).includes('jd=shop_add'));
  }
  for(const candidate of [catshomeNativeCartProducts(product,new Set(),isolated),
    catshomeNativeCartProducts(product,ready,{...isolated,NODE_ENV:'production'}),
    catshomeNativeCartProducts({...product,variants:product.variants!.map(v=>({...v,price:1}))},ready,isolated)]) {
    assert.ok(candidate.every(v=>v.websiteOnly && !v.nativeLineCart));
    assert.ok(!JSON.stringify(buildShopProductMessages('care',candidate)).includes('jd=shop_add'));
  }
});
