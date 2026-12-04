import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLegacyShopHomeMessages,
  buildShopFallbackMessages,
  buildShopHomeMessages,
  buildShopProductDetailMessages,
  buildShopProductMessages,
} from '../shop-flex';

describe('LINE hybrid shopping Flex', () => {
  it('starts with a desktop-safe Flex category picker and keeps mobile quick replies', () => {
    const raw = JSON.stringify(buildShopHomeMessages());
    assert.match(raw, /想幫毛孩找哪一種/);
    assert.match(raw, /"type":"flex"/);
    assert.match(raw, /quickReply/);
    assert.match(raw, /jd=shop_category&amp;category=treats|jd=shop_category&category=treats/);
    assert.match(raw, /jd=shop_cart/);
    assert.doesNotMatch(raw, /bark-sniff-shopping-hero-v1\.jpg/);
    assert.doesNotMatch(raw, /"type":"message"/);
  });

  it('keeps the legacy hero builder available for rollback', () => {
    const raw = JSON.stringify(buildLegacyShopHomeMessages());
    assert.match(raw, /bark-sniff-shopping-hero-v1\.jpg/);
    assert.match(raw, /"aspectRatio":"20:13"/);
  });

  it('renders real product photos with a neutral in-chat cart action', () => {
    const messages = buildShopProductMessages('treats', [{
      id: '1', title: '牛肉凍乾', handle: 'beef-freeze-dried', productType: '寵物零食',
      tags: ['凍乾'], imageUrl: 'https://cdn.example.com/beef.jpg', variantId: '11',
      variantTitle: '100g', price: 359, available: true,
    }]);
    const raw = JSON.stringify(messages);
    assert.match(raw, /carousel/);
    assert.match(raw, /beef\.jpg/);
    assert.match(raw, /NT\$359/);
    assert.match(raw, /看商品介紹/);
    assert.match(raw, /加入購物車/);
    assert.match(raw, /jd=shop_product/);
    assert.match(raw, /jd=shop_cart/);
    assert.match(raw, /jd=shop_add&amp;variant=11|jd=shop_add&variant=11/);
    assert.doesNotMatch(raw, /cart\/11:1/);
    assert.doesNotMatch(raw, /products\/beef-freeze-dried/);
    assert.match(raw, /"style":"primary"/);
    assert.match(raw, /"style":"secondary"/);
    assert.doesNotMatch(raw, /100g/);
    assert.match(raw, /jd=shop_category&amp;category=treats|jd=shop_category&category=treats/);
    assert.doesNotMatch(raw, /"type":"message"/);
  });

  it('shows five products and a LINE-native more card', () => {
    const products = Array.from({ length: 6 }, (_, index) => ({
      id: String(index), title: `商品 ${index}`, handle: `product-${index}`,
      productType: '寵物零食', tags: ['零食'], imageUrl: null,
      variantId: String(100 + index), variantTitle: '單一規格', price: 100,
      available: true,
    }));
    const raw = JSON.stringify(buildShopProductMessages('treats', products));
    assert.equal((raw.match(/"type":"bubble"/g) ?? []).length, 6);
    assert.match(raw, /jd=shop_more&amp;category=treats&amp;page=2|jd=shop_more&category=treats&page=2/);
    assert.doesNotMatch(raw, /商品 5/);

    const lastPage = JSON.stringify(buildShopProductMessages('treats', products, { page: 99 }));
    assert.match(lastPage, /商品 5/);
    assert.doesNotMatch(lastPage, /"contents":\[\]/);
  });

  it('keeps empty and failed categories navigable without quick replies', () => {
    const empty = JSON.stringify(buildShopProductMessages('toys', []));
    assert.match(empty, /"type":"flex"/);
    assert.match(empty, /jd=shop_home/);

    const failed = JSON.stringify(buildShopFallbackMessages('toys'));
    assert.match(failed, /jd=shop_category&amp;category=toys|jd=shop_category&category=toys/);
    assert.match(failed, /jd=shop_home/);
  });

  it('opens product information before adding and keeps cart reachable', () => {
    const raw = JSON.stringify(buildShopProductDetailMessages({
      id: '1', title: '雞霸', handle: 'jiba', productType: '寵物零食',
      tags: ['零食'], imageUrl: 'https://cdn.example.com/jiba.jpg',
      variantId: '11', variantTitle: '45g', price: 299, available: true,
      description: '台灣雞胸肉製作，適合日常犒賞。',
      variants: [
        { id: '10', title: '30g', price: 199, available: false },
        { id: '11', title: '45g', price: 299, available: true },
        { id: '12', title: '100g', price: 499, available: true },
      ],
    }));
    assert.match(raw, /台灣雞胸肉製作/);
    assert.match(raw, /45g/);
    assert.match(raw, /30g · NT\$199 · 售完/);
    assert.match(raw, /100g · NT\$499 · 有貨/);
    assert.match(raw, /jd=shop_add&amp;variant=12|jd=shop_add&variant=12/);
    assert.doesNotMatch(raw, /jd=shop_add&amp;variant=10|jd=shop_add&variant=10/);
    assert.match(raw, /jd=shop_add/);
    assert.match(raw, /jd=shop_cart/);
    assert.match(raw, /商品介紹/);
    assert.match(raw, /查看購物車/);
    assert.match(raw, /#F8F6EF/);
    assert.match(raw, /#203E54/);
    assert.match(raw, /"layout":"horizontal"/);
    assert.doesNotMatch(raw, /"hero"/);
  });
});
