import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  buildLegacyShopHomeMessages,
  buildShopFallbackMessages,
  buildShopDetailFailureMessages,
  buildShopHomeMessages,
  buildShopProductDetailMessages,
  buildShopProductMessages,
  parseShopDetailReturnPage,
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
    assert.equal([...raw.matchAll(/"height":"40px"/g)].length, 18);
  });

  it('links to the public new arrivals collection with or without group buys', () => {
    for (const showGroupBuy of [true, false]) {
      const card = JSON.parse(JSON.stringify(buildShopHomeMessages(showGroupBuy)))[0].contents;
      const actions = card.body.contents
        .map((item: { action?: { label: string } }) => item.action)
        .filter((action?: { label: string }) => action?.label === '新品上架');
      assert.deepEqual(actions, [{ type: 'uri', label: '新品上架', uri: 'https://furmosa.com/collections/new-arrivals' }]);
    }
  });


  it('preserves the exact 18 merged home action positions and native Flex limits', () => {
    const postback = (label: string, data: string) => ({
      type: 'postback', label, data: 'jd=' + data, displayText: label,
    });
    const category = (label: string, name: string) => postback(label, 'shop_category&category=' + name);
    const uri = (label: string, path: string) => ({ type: 'uri', label, uri: 'https://furmosa.com' + path });
    const body = [
      category('雞霸專區', 'chicken'), postback('本週優惠', 'shop_weekly'), category('團購專區', 'group_buy'),
      category('5 包 9 折', 'five_pack'), category('百元以下', 'budget'), postback('找商品', 'shop_search'),
      category('寵物零食', 'snacks'), category('清潔與照顧', 'care'), category('送禮與訂製', 'gifts_custom'),
      uri('新品上架', '/collections/new-arrivals'), uri('公益選物', '/collections/charity-selection'),
      category('聖誕禮盒', 'christmas'), category('玩具用品', 'toys'), category('全部商品', 'all'),
    ];
    const footer = [postback('購物車', 'shop_cart'), postback('找商品', 'shop_search'),
      uri('進入官網', ''), postback('聯繫客服', 'shop_support')];
    const collect = (value: unknown): Record<string, unknown>[] => {
      if (!value || typeof value !== 'object') return [];
      if (Array.isArray(value)) return value.flatMap(collect);
      const item = value as Record<string, unknown>;
      return item.action ? [item] : Object.values(item).flatMap(collect);
    };
    for (const showGroupBuy of [true, false]) {
      const messages = JSON.parse(JSON.stringify(buildShopHomeMessages(showGroupBuy)));
      assert.equal(messages.length, 1);
      const card = messages[0].contents;
      assert.equal(card.type, 'bubble');
      assert.equal(card.size, 'mega');
      const bodyBoxes = collect(card.body);
      const footerBoxes = collect(card.footer);
      assert.deepEqual(bodyBoxes.map(box => box.action), body);
      assert.deepEqual(footerBoxes.map(box => box.action), footer);
      assert.equal(bodyBoxes.length + footerBoxes.length, 18);
      assert.ok([...bodyBoxes, ...footerBoxes].every(box => box.height === '40px'));
      assert.equal(bodyBoxes[0].backgroundColor, '#FFD54A');
      assert.equal(bodyBoxes[9].backgroundColor, '#FFFFFF');
      assert.equal(messages[0].quickReply.items.length, 12);
      assert.ok(messages[0].quickReply.items.every((item: { action: { label: string } }) => item.action.label !== '新品上架'));
      assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 30 * 1024);
    }
    assert.deepEqual(buildShopHomeMessages(true), buildShopHomeMessages(false));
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


describe('v5 ordinary product specification presentation', () => {
  const parent = {
    id: '16086566371705', title: '合作商品', handle: 'partner', productType: '玩具', tags: ['fm-partner-v2'],
    imageUrl: null, variantId: '101', variantTitle: 'A', price: 150, available: true,
    variants: [{ id: '101', title: 'A', price: 150, available: true }, { id: '102', title: 'B', price: 350, available: true }],
  };
  const b = { ...parent, variantId: '102', variantTitle: 'B', price: 350 };
  it('makes the representative price explicit and keeps exact category navigation', () => {
    const list = JSON.stringify(buildShopProductMessages('toys', [parent]));
    assert.match(list, /目前規格：A/);
    assert.match(list, /看規格/);
    assert.match(list, /NT\$150/);
    const result = JSON.stringify(buildShopProductDetailMessages(parent, 'toys', undefined, { kind: 'ready', choices: [b], hasOtherSpecs: false }));
    assert.match(result, /看此規格/);
    assert.match(result, /NT\$350/);
    assert.match(result, /jd=shop_product&variant=102&category=toys/);
    assert.equal([...result.matchAll(/jd=shop_add/g)].length, 1);
    assert.match(result, /jd=shop_add&variant=101&category=toys/);
    assert.doesNotMatch(result, /jd=shop_add&variant=102/);
  });
  it('does not confuse retry with non-LINE availability, and does not expose failed primary', () => {
    const retry = JSON.stringify(buildShopProductDetailMessages(parent, 'all', undefined, { kind: 'retry', reason: 'unavailable' }));
    assert.match(retry, /暫時無法載入/);
    assert.doesNotMatch(retry, /其他規格目前無法在 LINE 購買|variant=102/);
    const changed = JSON.stringify(buildShopProductDetailMessages(parent, 'all', undefined, { kind: 'retry', reason: 'changed' }));
    assert.match(changed, /規格狀態可能剛有變動/);
    assert.doesNotMatch(changed, /暫時無法載入|variant=102/);
    const blocked = JSON.stringify(buildShopProductDetailMessages(parent, 'all', undefined, { kind: 'ready', choices: [], hasOtherSpecs: true }));
    assert.match(blocked, /其他規格目前無法在 LINE 購買/);
    assert.doesNotMatch(blocked, /NT\$350|variant=102/);
    assert.match(blocked, /https:\/\/furmosa.com\/products\/partner/);
    for (const retry of [true, false]) {
      const failed = JSON.stringify(buildShopDetailFailureMessages('all', '101', retry));
      assert.doesNotMatch(failed, /shop_add|NT\$/);
      assert.match(failed, /shop_support/);
    }
  });
  it('does not modify search detail, single variants or special detail payloads', () => {
    const options = { kind: 'ready' as const, choices: [b], hasOtherSpecs: false };
    const search = { query: 'A', page: 2 };
    assert.deepEqual(buildShopProductDetailMessages(parent, 'all', search, options), buildShopProductDetailMessages(parent, 'all', search));
    const single = { ...parent, variants: [parent.variants[0]!] };
    assert.deepEqual(buildShopProductDetailMessages(single, 'all', undefined, options), buildShopProductDetailMessages(single, 'all'));
    for (const category of ['weekly', 'budget', 'five_pack', 'chicken', 'christmas', 'group_buy', 'gifts_custom'] as const) {
      assert.deepEqual(buildShopProductDetailMessages(parent, category, undefined, options), buildShopProductDetailMessages(parent, category));
    }
  });
  it('never silently truncates an excessive card list or UTF-8 payload', () => {
    const choices = Array.from({ length: 12 }, (_, i) => ({ ...b, variantId: String(i+200) }));
    const excessive = JSON.stringify(buildShopProductDetailMessages(parent, 'all', undefined, { kind: 'ready', choices, hasOtherSpecs: false }));
    assert.match(excessive, /規格較多，請至官網查看/);
    assert.doesNotMatch(excessive, /variant=200|看此規格/);
    const long = JSON.stringify(buildShopProductDetailMessages(parent, 'all', undefined, { kind: 'ready', choices: [{ ...b, variantTitle: '規'.repeat(11000) }], hasOtherSpecs: false }));
    assert.match(long, /規格較多，請至官網查看/);
    assert.doesNotMatch(long, /variant=102|看此規格/);
    const hugePrimary = JSON.stringify(buildShopProductDetailMessages({ ...parent, title: '規'.repeat(11000) }, 'all', undefined, { kind: 'ready', choices: [b], hasOtherSpecs: false }));
    assert.match(hugePrimary, /到官網查看/);
    assert.doesNotMatch(hugePrimary, /重試商品|shop_add|NT\$/);
  });
});

describe('v7 ordinary category return navigation', () => {
  const ordinaryCategories = ['all', 'toys', 'lifestyle', 'treats', 'gifts', 'snacks', 'care', 'budget'] as const;
  const specialCategories = ['weekly', 'five_pack', 'chicken', 'christmas', 'group_buy', 'gifts_custom'] as const;
  const a = {
    id: '1001', title: '合作商品', handle: 'partner', productType: '玩具', tags: ['fm-partner-v2'],
    imageUrl: 'https://cdn.example.com/partner.jpg', variantId: '101', variantTitle: 'A', price: 99, available: true,
    variants: [{ id: '101', title: 'A', price: 99, available: true }, { id: '102', title: 'B', price: 150, available: true }],
  };
  const b = { ...a, variantId: '102', variantTitle: 'B', price: 150 };
  const products = Array.from({ length: 6 }, (_, index) => ({
    ...a, id: String(1001 + index), title: '商品 ' + index, variantId: String(101 + index * 10),
    variants: a.variants.map((variant, i) => ({ ...variant, id: String(101 + index * 10 + i) })),
  }));
  const ready = { kind: 'ready' as const, choices: [b], hasOtherSpecs: false };
  type Postback = { type: 'postback'; data: string; label: string; displayText?: string };

  function postbacks(value: unknown): Postback[] {
    if (Array.isArray(value)) return value.flatMap(postbacks);
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    if (record.type === 'postback') {
      assert.equal(typeof record.data, 'string');
      assert.equal(typeof record.label, 'string');
      return [record as Postback];
    }
    return Object.values(record).flatMap(postbacks);
  }

  function assertLineLimits(messages: unknown) {
    for (const action of postbacks(messages)) {
      assert.ok(Buffer.byteLength(action.data, 'utf8') <= 300);
      assert.ok([...action.label].length <= 20);
      if (new URLSearchParams(action.data).get('jd') === 'shop_add') {
        assert.ok(!new URLSearchParams(action.data).has('page'));
      }
    }
    // Serialized messages are the actual Flex schema sent to LINE.
    const decoded = JSON.parse(JSON.stringify(messages));
    for (const message of decoded) {
      assert.ok((message.quickReply?.items.length ?? 0) <= 13);
      if (message.type !== 'flex') continue;
      if (message.contents.type === 'carousel') {
        assert.ok(message.contents.contents.length <= 12);
        assert.ok(Buffer.byteLength(JSON.stringify(message.contents), 'utf8') <= 50_000);
        for (const card of message.contents.contents) {
          assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 30_000);
        }
      } else {
        assert.ok(Buffer.byteLength(JSON.stringify(message.contents), 'utf8') <= 30_000);
      }
    }
  }

  function mainDetailFooter(messages: unknown) {
    const [message] = JSON.parse(JSON.stringify(messages));
    const bubble = message.contents.type === 'carousel' ? message.contents.contents[0] : message.contents;
    assert.equal(message.quickReply.items.length, 12);
    return bubble.footer;
  }

  function returnData(category: typeof ordinaryCategories[number], page: number) {
    return `jd=shop_more&category=${category}&page=${page}`;
  }

  it('accepts one complete ASCII page of 2–9999 only', () => {
    for (const n of [2, 3, 10, 999, 1000, 9999]) {
      assert.equal(parseShopDetailReturnPage(new URLSearchParams({ page: String(n) })), n);
    }
    const invalid = ['', '0', '1', '00', '02', '-2', '+2', '2.0', '2e1', '10000', '２', '٢', ' 2', '2 ', '2\n', '2\r', '2\t', '2a', 'NaN', 'Infinity'];
    for (const page of invalid) {
      assert.equal(parseShopDetailReturnPage(new URLSearchParams({ page })), undefined, JSON.stringify(page));
    }
    assert.equal(parseShopDetailReturnPage(new URLSearchParams('jd=shop_product')), undefined);
    for (const query of ['page=2&page=2', 'page=2&page=3', 'page=2&page=', 'page=1&page=2']) {
      assert.equal(parseShopDetailReturnPage(new URLSearchParams(query)), undefined);
    }
  });

  it('keeps eight categories on their actual clamped list page by hero and detail button', () => {
    for (const category of ordinaryCategories) {
      for (const [requestedPage, actualPage] of [[undefined, 1], [1, 1], [2, 2], [9999, 2]] as const) {
        const messages = buildShopProductMessages(category, products, { page: requestedPage });
        const firstCard = JSON.parse(JSON.stringify(messages))[0].contents.contents[0];
        const product = products[(actualPage - 1) * 5]!;
        const suffix = actualPage > 1 ? `&page=${actualPage}` : '';
        const data = `jd=shop_product&variant=${product.variantId}&category=${category}${suffix}`;
        assert.equal(firstCard.hero.action.data, data);
        assert.equal(firstCard.footer.contents[0].action.data, data);
        assert.deepEqual(firstCard.footer.contents[1].action, {
          type: 'postback', label: '加入 LINE 購物車',
          data: `jd=shop_add&variant=${product.variantId}&category=${category}`, displayText: `加入 LINE 購物車：${product.title}`,
        });
        assertLineLimits(messages);
      }
    }
  });

  it('returns all eight category details, including old no-page cards, in a three-row footer', () => {
    for (const category of ordinaryCategories) {
      for (const [page, expected] of [[undefined, 1], [1, 1], [2, 2], [9999, 9999], [10000, 1], [2.5, 1]] as const) {
        const detail = buildShopProductDetailMessages(a, category, undefined, ready, page === undefined ? undefined : { page });
        const footer = mainDetailFooter(detail);
        assert.equal(footer.layout, 'vertical');
        assert.equal(footer.contents.length, 3);
        assert.deepEqual(footer.contents[0], {
          type: 'button', style: 'primary', color: '#203E54', height: 'sm',
          action: { type: 'postback', label: '加入 LINE 購物車', data: `jd=shop_add&variant=101&category=${category}`, displayText: '加入 LINE 購物車：合作商品' },
        });
        assert.deepEqual(footer.contents[1], {
          type: 'button', style: 'secondary', height: 'sm',
          action: { type: 'postback', label: '查看購物車', data: 'jd=shop_cart', displayText: '查看購物車' },
        });
        assert.equal(footer.contents[2].style, 'secondary');
        const label = category === 'all' ? '回全部商品' : '回分類列表';
        assert.deepEqual(footer.contents[2].action, {
          type: 'postback', label, data: returnData(category, expected), displayText: label,
        });
        assertLineLimits(detail);
      }
    }
  });

  it('carries page across A to B to A, with no change to add, price or cart actions', () => {
    for (const category of ordinaryCategories.filter(c => c !== 'budget')) {
      const first = buildShopProductDetailMessages(a, category, undefined, ready, { page: 2 });
      const second = buildShopProductDetailMessages(b, category, undefined, { ...ready, choices: [a] }, { page: 2 });
      for (const [detail, variantId, other] of [[first, '101', '102'], [second, '102', '101']] as const) {
        const productActions = postbacks(detail).filter(action => new URLSearchParams(action.data).get('jd') === 'shop_product');
        assert.deepEqual(productActions.map(item => item.data), [`jd=shop_product&variant=${other}&category=${category}&page=2`]);
        assert.equal(postbacks(detail).filter(action => new URLSearchParams(action.data).get('jd') === 'shop_add')[0]?.data,
          `jd=shop_add&variant=${variantId}&category=${category}`);
        assert.equal(mainDetailFooter(detail).contents[2].action.data, returnData(category, 2));
        const raw = JSON.stringify(detail);
        assert.match(raw, /NT\$99/);
        assert.match(raw, /NT\$150/);
        assertLineLimits(detail);
      }
    }
  });

  it('keeps budget representative-only even with navigation and options', () => {
    const list = JSON.stringify(buildShopProductMessages('budget', products, { page: 2 }));
    assert.match(list, /jd=shop_product&variant=151&category=budget&page=2/);
    assert.doesNotMatch(list, /目前規格|看規格|variant=152/);
    const detail = buildShopProductDetailMessages(a, 'budget', undefined, ready, { page: 2 });
    assert.equal(mainDetailFooter(detail).contents[2].action.data, returnData('budget', 2));
    assert.deepEqual(postbacks(detail).filter(x => new URLSearchParams(x.data).get('jd') === 'shop_add').map(x => x.data),
      ['jd=shop_add&variant=101&category=budget']);
    assert.doesNotMatch(JSON.stringify(detail), /其他 LINE 可選規格|NT\$150|variant=102/);
    const websiteOnly = buildShopProductMessages('budget', [{ ...a, websiteOnly: true }]);
    assert.ok(!postbacks(websiteOnly).some(x => ['shop_product', 'shop_add'].includes(new URLSearchParams(x.data).get('jd') ?? '')));
    assertLineLimits(detail);
  });

  it('keeps the original category and page in failures, retries, unavailable options and oversize fallbacks', () => {
    const category = 'toys';
    const page = 2;
    const nav = { page };
    for (const retry of [true, false]) {
      const messages = buildShopDetailFailureMessages(category, '101', retry, nav);
      const data = postbacks(messages).map(x => x.data);
      assert.deepEqual(data, [
        ...(retry ? ['jd=shop_product&variant=101&category=toys&page=2'] : []),
        returnData(category, page), 'jd=shop_support',
      ]);
      assertLineLimits(messages);
    }
    for (const reason of ['unavailable', 'changed'] as const) {
      const detail = buildShopProductDetailMessages(a, category, undefined, { kind: 'retry', reason }, nav);
      assert.equal(mainDetailFooter(detail).contents[2].action.data, returnData(category, page));
      assert.ok(postbacks(detail).some(x => x.label === '重試規格' && x.data === 'jd=shop_product&variant=101&category=toys&page=2'));
      assertLineLimits(detail);
    }
    const unavailable = buildShopProductDetailMessages(a, category, undefined, { kind: 'ready', choices: [], hasOtherSpecs: true }, nav);
    assert.match(JSON.stringify(unavailable), /其他規格目前無法在 LINE 購買/);
    assert.equal(mainDetailFooter(unavailable).contents[2].action.data, returnData(category, page));
    assertLineLimits(unavailable);
    const many = buildShopProductDetailMessages(a, category, undefined, {
      kind: 'ready', choices: Array.from({ length: 12 }, (_, i) => ({ ...b, variantId: String(i + 200) })), hasOtherSpecs: false,
    }, nav);
    assert.match(JSON.stringify(many), /規格較多/);
    assert.equal(mainDetailFooter(many).contents[2].action.data, returnData(category, page));
    assertLineLimits(many);
    const huge = buildShopProductDetailMessages({ ...a, title: '規'.repeat(11000) }, category, undefined, ready, nav);
    assert.equal(huge[0]?.type, 'text');
    assert.ok(postbacks(huge).some(x => x.data === returnData(category, page)));
    assert.ok(!postbacks(huge).some(x => x.data.startsWith('jd=shop_add')));
    assertLineLimits(huge);
  });

  it('preserves fallback all eligibility and home return when original category is missing or invalid', () => {
    const nav = { unknownCategory: true, page: 9999 };
    const detail = buildShopProductDetailMessages(a, 'all', undefined, ready, nav);
    assert.deepEqual(mainDetailFooter(detail).contents[2].action, {
      type: 'postback', label: '購物首頁', data: 'jd=shop_home', displayText: '購物首頁',
    });
    assert.ok(postbacks(detail).some(x => x.data === 'jd=shop_add&variant=101&category=all'));
    assert.deepEqual(postbacks(detail).filter(x => new URLSearchParams(x.data).get('jd') === 'shop_product').map(x => x.data),
      ['jd=shop_product&variant=102']);
    const retry = buildShopProductDetailMessages(a, 'all', undefined, { kind: 'retry', reason: 'unavailable' }, nav);
    assert.ok(postbacks(retry).some(x => x.data === 'jd=shop_product&variant=101' && x.label === '重試規格'));
    for (const available of [true, false]) {
      const failure = buildShopDetailFailureMessages('all', '101', available, nav);
      assert.deepEqual(postbacks(failure).map(x => x.data), [
        ...(available ? ['jd=shop_product&variant=101'] : []), 'jd=shop_home', 'jd=shop_support',
      ]);
      assertLineLimits(failure);
    }
    const huge = buildShopProductDetailMessages({ ...a, title: '規'.repeat(11000) }, 'all', undefined, ready, nav);
    assert.ok(postbacks(huge).some(x => x.data === 'jd=shop_home'));
    assertLineLimits(detail);
    assertLineLimits(retry);
    assertLineLimits(huge);
  });

  it('matches exact v5 search and special payloads on both pages, including detail failures', () => {
    // SHA-256 snapshots generated from the exact v5 base 95689d8, not the modified builder.
    // These intentionally exclude only ordinary detail/page-navigation changes.
    const specialPayloads = specialCategories.map(category => [
      buildShopProductMessages(category, products, { page: 1 }),
      buildShopProductMessages(category, products, { page: 2 }),
      buildShopProductDetailMessages(a, category, undefined, ready, { page: 2 }),
      buildShopDetailFailureMessages(category, '101', true, { page: 2 }),
      buildShopDetailFailureMessages(category, '101', false, { page: 2 }),
    ]);
    const searchPayloads = [
      buildShopProductMessages('all', products, { search: '合作商品', page: 1 }),
      buildShopProductMessages('all', products, { search: '合作商品', page: 2 }),
      buildShopProductDetailMessages(a, 'all', { query: '合作商品', page: 2 }, ready, { page: 2 }),
    ];
    const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    assert.equal(hash(specialPayloads), '505584c449bf5a26e47fa5ef7c36f2fc9c8c1b1e2a17ff9ecd9b4ca2b2156542');
    assert.equal(hash(searchPayloads), '8ef8b74e6042a6acd87c5a09fbe8004ff699408d1685fc4073cd9a4c72c9cfa8');
    for (const messages of [...specialPayloads.flat(), ...searchPayloads]) assertLineLimits(messages);
  });
});

describe('v11-M1 supplier storefront and existing LINE navigation', () => {
  it('preserves exact supplier card destinations beside ordinary LINE cards without exposing LINE purchase actions', async () => {
    const { CATSHOME_PRODUCT_ID, vendorDirectWebsitePath, vendorDirectWebsiteProducts } = await import('../vendor-direct');
    const { filterLineShopSearch, lineShopDetailInListing } = await import('../shop-catalog');
    // Fixed public supplier fixture from main, not a new eligibility rule.
    const supplier: import('../shop-catalog').LineShopProduct = {
      id: CATSHOME_PRODUCT_ID, title: '貓的娘家｜天然豆腐貓砂 6L',
      handle: 'catshome-natural-tofu-litter', productType: '貓砂', tags: ['fm-kind-care'],
      imageUrl: 'https://example.invalid/test-supplier.png',
      variantId: '68622234321273', variantTitle: '3入', price: 599, available: true,
      variants: [
        { id: '68622234321273', title: '3入', price: 599, available: true },
        { id: '68622234354041', title: '6入', price: 999, available: true },
      ],
    };
    const direct = vendorDirectWebsiteProducts(supplier);
    assert.equal(direct.length, 2);
    const ordinary = {
      id: '16086566371705', title: '合成普通商品', handle: 'synthetic-normal', productType: '玩具',
      tags: ['fm-partner-v2'], imageUrl: 'https://example.invalid/test-normal.png',
      variantId: '910001', variantTitle: '標準', price: 100, available: true,
      variants: [
        { id: '910001', title: '標準', price: 100, available: true },
        { id: '910002', title: '第二規格', price: 120, available: true },
      ],
    };
    const actions = (value: unknown): Record<string, unknown>[] => {
      if (!value || typeof value !== 'object') return [];
      if (Array.isArray(value)) return value.flatMap(actions);
      const item = value as Record<string, unknown>;
      return [...(item.action && typeof item.action === 'object' ? [item.action as Record<string, unknown>] : []),
        ...Object.entries(item).filter(([key]) => key !== 'action').flatMap(([, v]) => actions(v))];
    };
    const bubbles = (messages: unknown) => {
      const parsed = JSON.parse(JSON.stringify(messages));
      return parsed.find((message: { type: string }) => message.type === 'flex').contents.contents;
    };
    for (const category of ['all', 'care', 'lifestyle'] as const) {
      const cards = bubbles(buildShopProductMessages(category, [...direct, ordinary]));
      const plain = bubbles(buildShopProductMessages(category, [ordinary]));
      assert.deepEqual(cards[2], plain[0]);
      for (const [index, product] of direct.entries()) {
        const card = cards[index];
        const path = vendorDirectWebsitePath(product.variantId);
        assert.equal(path, '/cart/' + product.variantId + ':1');
        const found = actions(card);
        assert.equal(found.length, 2);
        for (const action of found) {
          assert.equal(action.type, 'uri');
          assert.equal(action.label, '到官網結帳');
          assert.equal(action.uri, 'https://furmosa.com' + path);
          assert.equal(action.data, undefined);
        }
        const text = JSON.stringify(card);
        assert.ok(text.includes(product.variantTitle));
        assert.ok(text.includes('NT$' + product.price));
        assert.ok(text.includes('廠商直寄｜台灣本島宅配免運，不提供超商取貨。'));
        assert.doesNotMatch(text, /jd=shop_add|jd=shop_product|page=|目前規格：/);
      }
      const supplierSnapshot = lineShopDetailInListing(supplier.variantId, category, [supplier, ordinary]);
      assert.ok(supplierSnapshot);
      assert.equal(supplierSnapshot.candidates.length, 0);
      const ordinarySnapshot = lineShopDetailInListing(ordinary.variantId, category, [supplier, ordinary]);
      assert.ok(ordinarySnapshot);
      assert.ok(ordinarySnapshot.candidates.every(p => vendorDirectWebsitePath(p.variantId) === null));
    }
    assert.deepEqual(filterLineShopSearch(direct, '貓砂'), []);
    const oldDetail = buildShopProductDetailMessages(ordinary, 'all', undefined, undefined, { page: 2 });
    assert.ok(actions(oldDetail).some(a => a.data === 'jd=shop_more&category=all&page=2'));
    const oldSearchDetail = buildShopProductDetailMessages(ordinary, 'all', { query: '合成普通', page: 2 });
    assert.ok(actions(oldSearchDetail).some(a => typeof a.data === 'string' && a.data.startsWith('jd=shop_search') && a.data.includes('page=2')));
  });
});
