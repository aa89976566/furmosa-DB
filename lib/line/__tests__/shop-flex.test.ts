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
  it('shows a compact button menu with a single in-card shortcut for the cart', () => {
    const raw = JSON.stringify(buildShopHomeMessages());
    assert.ok(raw.indexOf('雞霸專區', raw.indexOf('contents')) < raw.indexOf('本週優惠'));
    for (const action of ['jd=shop_category&category=chicken', 'jd=shop_category&category=group_buy', 'jd=shop_search', 'jd=shop_category&category=gifts_custom']) {
      assert.ok(raw.includes(action));
      assert.ok(JSON.stringify(buildShopHomeMessages(false)).includes(action));
    }
    assert.match(raw, /charity-selection/);
    assert.match(raw, /"type":"flex"/);
    const quickReplies = JSON.parse(raw)[0].quickReply.items.map((item: { action: { data: string } }) => item.action.data);
    assert.ok(quickReplies.includes('jd=shop_cart'));
    assert.ok(quickReplies.includes('jd=shop_category&category=snacks'));
    assert.ok(quickReplies.includes('jd=shop_category&category=care'));
    assert.ok(!quickReplies.includes('jd=shop_category&category=lifestyle'));
    assert.doesNotMatch(raw, /"type":"image"|優惠選購|日常與送禮/);
    assert.equal([...raw.matchAll(/#FFD54A/g)].length, 1);
    assert.match(raw, /5 包 9 折/);
    assert.match(raw, /百元以下/);
    assert.equal([...JSON.stringify(JSON.parse(raw)[0].contents).matchAll(/jd=shop_cart/g)].length, 1);
    assert.match(raw, /jd=shop_category&category=budget/);
    assert.match(raw, /jd=shop_weekly/);
    assert.match(raw, /jd=shop_category&category=snacks/);
    assert.match(raw, /jd=shop_category&category=christmas/);
    assert.match(raw, /jd=shop_support/);
    assert.match(raw, /任選 5 包 9 折|團購專區/);
    assert.doesNotMatch(raw, /按毛孩找|"label":"(?:狗狗|貓咪|小動物)"/);
    assert.match(raw, /jd=shop_cart/);
    assert.doesNotMatch(raw, /bark-sniff-shopping-hero-v1\.jpg/);
    assert.doesNotMatch(raw, /"type":"message"/);
  });

  it('uses the LINE Flex box height field for all shopping menu buttons', () => {
    const raw = JSON.stringify(buildShopHomeMessages());
    assert.doesNotMatch(raw, /"minHeight":/);
    assert.equal([...raw.matchAll(/"height":"40px"/g)].length, 17);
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
      variantTitle: '100g', price: 359, available: true, description: '牛肉凍乾，口感酥脆。',
    }]);
    const raw = JSON.stringify(messages);
    assert.match(raw, /carousel/);
    assert.match(raw, /beef\.jpg/);
    assert.match(raw, /牛肉凍乾，口感酥脆。/);
    assert.match(raw, /NT\$359/);
    assert.match(raw, /看商品介紹/);
    assert.match(raw, /加入 LINE 購物車/);
    assert.match(raw, /jd=shop_product/);
    assert.match(raw, /jd=shop_cart/);
    assert.match(raw, /jd=shop_add&amp;variant=11|jd=shop_add&variant=11/);
    assert.doesNotMatch(raw, /cart\/11:1/);
    assert.doesNotMatch(raw, /products\/beef-freeze-dried/);
    assert.match(raw, /"style":"primary"/);
    assert.match(raw, /"style":"secondary"/);
    assert.doesNotMatch(raw, /100g/);
    assert.match(raw, /jd=shop_category&category=snacks/);
    assert.doesNotMatch(raw, /"type":"message"/);
  });

  it('shows one photo and description per featured product with in-chat detail and cart actions', () => {
    const products = [
      { id: '1', title: '三寶同行組合', handle: 'bundle-06-04-2026', imageUrl: 'https://cdn.example.com/bundle.jpg', description: '三種零食一次試。' },
      { id: '2', title: '雞霸', handle: 'chicken-fillet', imageUrl: 'https://cdn.example.com/chicken.jpg', description: '雞胸肉製成的肉乾。' },
    ].map(product => ({ ...product, productType: '零食', tags: [], variantId: product.id,
      variantTitle: '單一規格', price: 359, available: true }));
    const raw = JSON.stringify(buildShopProductMessages('weekly', products));
    const cards = JSON.parse(raw)[0].contents.contents;
    assert.equal(cards.length, 3);
    for (const [index, product] of products.entries()) {
      assert.equal(cards[index].hero.url, product.imageUrl);
      assert.ok(cards[index].body.contents.some((component: { text?: string }) => component.text === product.description));
      const [add, offer] = cards[index].footer.contents;
      assert.equal(add.action.data, `jd=shop_add&variant=${product.variantId}&category=weekly`);
      assert.equal(offer.action.type, 'uri');
      assert.equal(offer.action.uri, 'https://furmosa.com/pages/weekly-deals#deal-' + product.id);
      assert.equal(cards[index].hero.action.type, 'postback');
      assert.equal(cards[index].hero.action.data, `jd=shop_product&variant=${product.variantId}&category=weekly`);
    }
    const other = JSON.stringify(buildShopProductMessages('chicken', products));
    assert.doesNotMatch(other, /"type":"uri"/);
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
    }, 'chicken'));
    assert.match(raw, /台灣雞胸肉製作/);
    assert.match(raw, /45g/);
    assert.match(raw, /jd=shop_add&variant=11&category=chicken/);
    assert.match(raw, /jd=shop_cart/);
    assert.match(raw, /商品介紹/);
    assert.match(raw, /查看購物車/);
    assert.match(raw, /#F8F6EF/);
    assert.match(raw, /#203E54/);
    assert.match(raw, /"layout":"horizontal"/);
    assert.doesNotMatch(raw, /"hero"/);
  });
});

it('keeps a direct gift link when the catalog fails or no variant qualifies', () => {
  for (const messages of [buildShopFallbackMessages('christmas'), buildShopProductMessages('christmas', [])]) {
    assert.ok(JSON.stringify(messages).includes('https://furmosa.com/products/furmosa-christmas-pet-party-set'));
  }
  assert.match(JSON.stringify(buildShopFallbackMessages('christmas')), /jd=shop_category&category=christmas/);
  assert.doesNotMatch(JSON.stringify(buildShopFallbackMessages('chicken')), /furmosa-christmas/);
});

it('keeps group and custom navigation distinct across empty, website-only and error states', () => {
  for (const category of ['group_buy', 'gifts_custom'] as const) {
    const empty = JSON.stringify(buildShopProductMessages(category, [], { publicProductsAvailable: false }));
    const website = JSON.stringify(buildShopProductMessages(category, [], { publicProductsAvailable: true }));
    const error = JSON.stringify(buildShopFallbackMessages(category));
    assert.match(empty, /目前沒有公開可售商品/);
    assert.match(website, /目前沒有可在 LINE 購買的商品/);
    assert.match(error, /讀取失敗/);
    for (const raw of [empty, website, error]) {
      assert.match(raw, /collections\//);
      assert.match(raw, /jd=shop_support/);
      assert.doesNotMatch(raw, /pages\/weekly-deals/);
      assert.match(raw, /jd=shop_home/);
    }
  }
});

it('keeps search pagination and exact read-only detail actions in the ordinary category', () => {
  const products = Array.from({ length: 6 }, (_, index) => ({
    id: String(index), title: '雞霸 ' + index, handle: 'chicken-fillet', productType: '零食', tags: [],
    imageUrl: null, variantId: String(100 + index), variantTitle: '50g', price: 165, available: true,
  }));
  const first = buildShopProductMessages('all', products, { search: '雞霸' });
  const firstRaw = JSON.stringify(first);
  assert.match(firstRaw, /jd=shop_search_product&variant=100&query=%E9%9B%9E%E9%9C%B8&page=1/);
  assert.doesNotMatch(firstRaw, /jd=shop_add/);
  assert.match(firstRaw, /50g/);
  assert.match(firstRaw, /NT\$165/);
  assert.match(firstRaw, /jd=shop_search&query=%E9%9B%9E%E9%9C%B8&page=2/);
  assert.ok(JSON.parse(firstRaw)[0].quickReply.items.length <= 13);
  const next = JSON.stringify(buildShopProductMessages('all', products, { search: '雞霸', page: 2 }));
  assert.match(next, /jd=shop_search_product&variant=105&query=%E9%9B%9E%E9%9C%B8&page=2/);
  assert.doesNotMatch(next, /jd=shop_add/);
  assert.match(next, /jd=shop_search&query=%E9%9B%9E%E9%9C%B8&page=1/);
  assert.match(JSON.stringify(buildShopProductMessages('all', [], { search: '雞霸' })), /LINE 可購商品中找不到符合的商品/);
});

it('shows exact group website variants and custom inquiry only, without weekly or LINE add actions', () => {
  const p = { id: '1', title: '拼圖喵主食餐包', handle: 'group-meal', productType: '主食', tags: [], imageUrl: null,
    variantId: '65262718976377', variantTitle: '火雞肉', price: 165, available: true, websiteOnly: true };
  const group = JSON.stringify(buildShopProductMessages('group_buy', [p]));
  assert.match(group, /火雞肉/);
  assert.match(group, /NT\$165/);
  assert.match(group, /products\/group-meal\?variant=65262718976377/);
  assert.doesNotMatch(group, /jd=shop_add|pages\/weekly-deals/);
  const gift = JSON.stringify(buildShopProductMessages('gifts_custom', [{ ...p, inquiryOnly: true }]));
  assert.match(gift, /參考費用/);
  assert.match(gift, /需先確認委託/);
  assert.match(gift, /jd=shop_support/);
  assert.doesNotMatch(gift, /jd=shop_add/);
});
