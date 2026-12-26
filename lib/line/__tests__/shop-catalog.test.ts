import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildShopProductMessages } from '../shop-flex';
import {
  filterLineShopSearch,
  specialCategoryBrowseProducts,
  parseLineShopSearch,
  findLineShopProduct,
  findLineShopProductInListing,
  getLineShopProductDetailSnapshot,
  lineShopDetailInListing,
  resolveLineShopDetailOptions,
  uniqueLineShopDetailTierIds,
  listLineShopListing,
  getCartUrl,
  getProductUrl,
  normalizeShopifyProducts,
  productMatchesCategory,
} from '../shop-catalog';

const products = normalizeShopifyProducts({
  products: [
    {
      id: 1,
      title: '牛肉凍乾',
      handle: 'beef-freeze-dried',
      product_type: '寵物零食',
      tags: ['凍乾'],
      images: [{ src: 'https://cdn.example.com/beef.jpg' }],
      variants: [
        { id: 10, title: '50g', price: '199.00', available: false },
        { id: 11, title: '100g', price: '359.00', available: true },
      ],
    },
    {
      id: 2,
      title: '拉扯繩',
      handle: 'rope-toy',
      product_type: '寵物玩具',
      tags: ['互動玩具'],
      variants: [{ id: 20, title: 'Default Title', price: '299', available: true }],
    },
  ],
});

describe('LINE shop catalog', () => {
  it('normalizes products and chooses the first available variant', () => {
    assert.equal(products.length, 2);
    assert.equal(products[0]?.variantId, '11');
    assert.equal(products[0]?.price, 359);
    assert.equal(products[0]?.imageUrl, 'https://cdn.example.com/beef.jpg');
    assert.deepEqual(products[0]?.variants, [
      { id: '10', title: '50g', price: 199, available: false },
      { id: '11', title: '100g', price: 359, available: true },
    ]);
  });

  it('can select every Shopify variant without duplicating product cards', async () => {
    const { selectLineShopVariant } = await import('../shop-catalog');
    const selected = selectLineShopVariant(products[0]!, '10');
    assert.equal(selected?.variantId, '10');
    assert.equal(selected?.variantTitle, '50g');
    assert.equal(selected?.price, 199);
    assert.equal(selected?.available, false);
  });

  it('resolves a featured product at its storefront price and rejects sold-out variants', async (t) => {
    const fetchListing = t.mock.method(globalThis, 'fetch', async (_url: string) => Response.json({
      id: 1, title: '雞霸', handle: 'chicken-fillet', type: '寵物零食',
      description: '<p>雞胸肉製成</p>', tags: [],
      featured_image: '//cdn.example.com/chicken.jpg',
      variants: [
        { id: 11, title: '50g', price: 16500, available: false },
        { id: 12, title: '100g', price: 30000, available: true },
      ],
    }));

    assert.equal(await findLineShopProduct('11', 'chicken'), undefined);
    const item = await findLineShopProduct('12', 'chicken', true);
    assert.equal(item?.price, 300);
    assert.equal(item?.imageUrl, 'https://cdn.example.com/chicken.jpg');
    assert.equal(item?.description, '雞胸肉製成');
    assert.equal(fetchListing.mock.calls.length, 2);
    assert.equal(fetchListing.mock.calls[0]?.arguments[0], 'https://furmosa.com/products/chicken-fillet.js');
  });

  it('lists all six made-to-order chicken flavours and packs even at zero or negative stock', async (t) => {
    // Shopify CONTINUE means available=true regardless of inventory_quantity.
    // LINE follows storefront availability, not a locally invented stock threshold.
    const variants = [
      { id: 101, title: '雞肉原味', price: 16500, available: true, inventory_quantity: 1 },
      { id: 102, title: '牛肉紫薯', price: 20000, available: true, inventory_quantity: -1 },
      { id: 103, title: '羊肉蘋果', price: 20000, available: true, inventory_quantity: 0 },
      { id: 104, title: '限量版｜雞肉原味（兩片裝）', price: 16500, available: true, inventory_quantity: 0 },
      { id: 105, title: '限量版｜牛肉紫薯（兩片裝）', price: 20000, available: true, inventory_quantity: -1 },
      { id: 106, title: '限量版｜羊肉蘋果（兩片裝）', price: 20000, available: true, inventory_quantity: 0 },
    ];
    t.mock.method(globalThis, 'fetch', async () => Response.json({
      id: 1, title: '雞霸', handle: 'chicken-fillet', type: '寵物零食',
      description: '<p>三種口味，接單現做</p>', tags: [], variants,
    }));
    const cards = await listLineShopListing('chicken');
    assert.deepEqual(cards.map(p => [p.variantId, p.variantTitle, p.price]),
      variants.map(v => [String(v.id), v.title, v.price / 100]));
    const first = JSON.stringify(buildShopProductMessages('chicken', cards, { page: 1 }));
    const second = JSON.stringify(buildShopProductMessages('chicken', cards, { page: 2 }));
    assert.ok(first.includes('jd=shop_more&category=chicken&page=2'));
    assert.ok(!first.includes('jd=shop_add&variant=106&category=chicken'));
    for (const [index, variant] of variants.entries()) {
      const messages = index < 5 ? first : second;
      assert.ok(messages.includes(variant.title));
      assert.ok(messages.includes('jd=shop_add&variant=' + variant.id + '&category=chicken'));
      const selected = await findLineShopProduct(String(variant.id), 'chicken', true);
      assert.equal(selected?.variantTitle, variant.title);
      assert.equal(selected?.price, variant.price / 100);
    }
  });

  it('classifies products without changing Shopify data', () => {
    assert.equal(productMatchesCategory(products[0]!, 'treats'), true);
    assert.equal(productMatchesCategory(products[0]!, 'toys'), false);
    assert.equal(productMatchesCategory(products[1]!, 'toys'), true);
  });

  it('does not misclassify a food-hiding toy as food', () => {
    const toy = { ...products[1]!, title: '藏食益智玩具', tags: ['藏食'] };
    assert.equal(productMatchesCategory(toy, 'treats'), false);
    assert.equal(productMatchesCategory(toy, 'toys'), true);
  });

  it('shows gifts but excludes booking services from shopping', () => {
    const gift = {
      ...products[1]!,
      title: '雞霸吊飾',
      productType: '手作黏土吊飾',
      tags: ['禮品', '鑰匙圈'],
    };
    const booking = {
      ...products[1]!,
      title: '動物溝通預約',
      productType: '預約服務',
      tags: ['動物溝通'],
    };
    assert.equal(productMatchesCategory(gift, 'gifts'), true);
    assert.equal(productMatchesCategory(gift, 'all'), true);
    assert.equal(productMatchesCategory(booking, 'gifts'), false);
    assert.equal(productMatchesCategory(booking, 'all'), false);
  });

  it('keeps生活用品 separate from toys and treats', () => {
    const brush = {
      ...products[1]!,
      title: 'KONG ZOOM GROOM 除毛按摩刷',
      productType: 'Pet Grooming Tools',
      tags: ['洗澡用品', '美容清潔'],
    };
    assert.equal(productMatchesCategory(brush, 'lifestyle'), true);
    assert.equal(productMatchesCategory(brush, 'toys'), false);
    assert.equal(productMatchesCategory(brush, 'treats'), false);
  });

  it('builds Shopify product and cart URLs', () => {
    assert.equal(getProductUrl(products[0]!), 'https://furmosa.com/products/beef-freeze-dried');
    assert.equal(getCartUrl(products[0]!), 'https://furmosa.com/cart/11:1');
  });
});

describe('Christmas LINE listing', () => {
  const gift = {
    id: 16021756707193, handle: 'furmosa-christmas-pet-party-set', title: '毛孩聖誕派對禮',
    variants: [
      { id: 65427300516217, title: '汪の聖誕派對禮（紅）', price: 45000, available: true },
      { id: 65427300548985, title: '喵の聖誕派對禮（綠）', price: 45000, available: true },
      { id: 3, title: '售完', price: 45000, available: false },
    ],
  };

  it('offers both available variants separately and refreshes the green selection', async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      assert.equal(url, 'https://furmosa.com/products/furmosa-christmas-pet-party-set.js');
      return Response.json(gift);
    });
    const cards = await listLineShopListing('christmas');
    assert.deepEqual(cards.map(p => [p.variantId, p.title, p.price]), [
      ['65427300516217', '汪の聖誕派對禮（紅）', 450],
      ['65427300548985', '喵の聖誕派對禮（綠）', 450],
    ]);
    assert.equal((await findLineShopProduct('65427300548985', 'christmas', true))?.title, cards[1]?.title);
    assert.equal(await findLineShopProduct('3', 'christmas'), undefined);
  });

  it('recovers a renamed handle by ID and rejects a replacement product', async t => {
    let wrong = false;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('/search/suggest.json')) {
        return Response.json({ resources: { results: { products: [{ id: gift.id, handle: 'renamed' }] } } });
      }
      if (url.endsWith('/renamed.js') && !wrong) return Response.json({ ...gift, handle: 'renamed' });
      return Response.json({ ...gift, id: 10 });
    });
    assert.equal((await listLineShopListing('christmas'))[0]?.handle, 'renamed');
    wrong = true;
    await assert.rejects(listLineShopListing('christmas'), /主打商品/);
  });
});

describe('Shopify PIM category precedence', () => {
  it('uses the single canonical kind, not misleading product names', () => {
    const toy = { ...products[0]!, title:'藏食餅乾娃娃', tags:['fm-kind-toy','fm-pet-dog'] };
    assert.equal(productMatchesCategory(toy,'toys'),true);
    assert.equal(productMatchesCategory(toy,'treats'),false);
    const human = { ...toy, tags:['fm-kind-home','fm-audience-human'] };
    assert.equal(productMatchesCategory(human,'toys'),false);
    assert.equal(productMatchesCategory(human,'lifestyle'),true);
    const food = { ...toy, tags:['fm-kind-food','fm-food-treat'] };
    assert.equal(productMatchesCategory(food,'treats'),true);
    assert.equal(productMatchesCategory({...food,tags:['fm-kind-food','fm-food-main']},'treats'),false);
    assert.equal(productMatchesCategory({...food,tags:['fm-kind-health','fm-food-treat']},'treats'),false);
    assert.equal(productMatchesCategory({...toy,tags:['fm-kind-service']},'all'),false);
    assert.equal(productMatchesCategory({...toy,tags:['fm-kind-toy','fm-kind-food']},'toys'),false);
  });
});

it('searches only caller-supplied available LINE products and requires an explicit command', () => {
  assert.equal(parseLineShopSearch('找　牛肉'), '牛肉');
  for (const raw of ['牛肉', '找牛肉', '找 ', '繼續結帳', '找 ' + '牛'.repeat(31)]) assert.equal(parseLineShopSearch(raw), null);
  assert.deepEqual(filterLineShopSearch(products, '牛肉 100g').map(p => p.variantId), ['11']);
  assert.deepEqual(filterLineShopSearch([{ ...products[0], websiteOnly: true }], '牛肉'), []);
  assert.deepEqual(filterLineShopSearch(products, '不存在'), []);
});

it('exposes every public group variant while preserving existing exact checkout eligibility', () => {
  const parent = normalizeShopifyProducts({ products: [{ id: 33, title: '拼圖喵主食餐包', handle: 'group-meal', tags: [], variants: [
    { id: 101, title: '雞肉', price: '165', available: true },
    { id: 102, title: '火雞', price: '165', available: true },
    { id: 103, title: '牛肉', price: '165', available: false },
  ] }] })[0]!;
  const cards = specialCategoryBrowseProducts('group_buy', [parent], [parent]);
  assert.deepEqual(cards.map(p => [p.variantId, p.websiteOnly]), [['101', false], ['102', true]]);
  assert.deepEqual(specialCategoryBrowseProducts('group_buy', [parent], []).map(p => p.websiteOnly), [true,true]);
  const conflict = specialCategoryBrowseProducts('group_buy', [parent], [{ ...parent, price: 999 }]);
  assert.ok(conflict.every(p => p.websiteOnly));
  const custom = { ...parent, tags: ['fm-kind-custom'] };
  assert.ok(specialCategoryBrowseProducts('gifts_custom', [custom], [custom]).every(p => p.websiteOnly && p.inquiryOnly));
  assert.deepEqual(specialCategoryBrowseProducts('group_buy', [], [parent]), []);
});

it('renders the audited six group and five custom variants without any unmapped LINE add action', () => {
  const fixtures = [
    { category: 'group_buy' as const, id: 33, title: '拼圖喵廚房主食餐包｜400g', handle: '拼圖喵廚房主食餐包-400g', tags: [], variants:
      [['65262718943609','雞肉佐鰹魚蝦仁',165],['65262718976377','Q彈多汁火雞肉',165],['65262719009145','尊榮頂級燉牛肉',165],['65262719041913','鄉野奔放鵪鶉肉',165],['65262719074681','法式軟嫩鮮鴨肉',165],['65329791172985','養生補氣吃鱸魚',165]] },
    { category: 'gifts_custom' as const, id: 44, title: '客製寵物水彩故事畫', handle: '1997-barlow-art-客製畫作委託', tags: ['fm-kind-custom'], variants:
      [['64857020137849','1 隻',2000],['64857882558841','2 隻',2500],['64857882591609','3 隻',3000],['64857882624377','4 隻',3500],['64857882657145','5 隻',4000]] },
  ];
  for (const fixture of fixtures) {
    const products = normalizeShopifyProducts({ products: [{ id: fixture.id, title: fixture.title, handle: fixture.handle, tags: fixture.tags,
      variants: fixture.variants.map(([id,title,price]) => ({ id: String(id), title: String(title), price: String(price), available: true })) }] });
    const browsable = specialCategoryBrowseProducts(fixture.category, products, []);
    assert.deepEqual(browsable.map(p => [p.variantId,p.variantTitle,p.price]), fixture.variants);
    const raw = [1,2].map(page => JSON.stringify(buildShopProductMessages(fixture.category, browsable, { page }))).join('');
    for (const [id] of fixture.variants) assert.ok(raw.includes('?variant='+id));
    assert.doesNotMatch(raw, /jd=shop_add/);
  }
});


describe('v5 detail choices (display-only)', () => {
  const partner = normalizeShopifyProducts({ products: [{
    id: '16086566371705', title: '合作商品', handle: 'partner', tags: ['fm-partner-v2'],
    variants: [
      { id: '101', title: 'A', price: 150, available: true },
      { id: '102', title: 'B', price: 350, available: true },
      { id: '103', title: 'C', price: 450, available: false },
      { id: '104', title: 'D', price: 550, available: true },
    ],
  }] })[0]!;
  it('selects A→B→A with identical finder results and distinct prices', () => {
    const a = lineShopDetailInListing('101', 'all', [partner])!;
    assert.deepEqual(a.product, findLineShopProductInListing('101', 'all', [partner]));
    assert.deepEqual(a.candidates.map(p => [p.variantId, p.price]), [['102', 350], ['104', 550]]);
    const b = lineShopDetailInListing('102', 'all', [partner])!;
    assert.equal(b.product.price, 350);
    assert.equal(b.candidates[0]?.variantId, '101');
    assert.deepEqual(b.candidates[0], a.product);
    assert.equal(lineShopDetailInListing('103', 'all', [partner]), undefined);
    assert.equal(lineShopDetailInListing('not-numeric', 'all', [partner]), undefined);
  });
  it('does not widen categories, tags, IDs or cross-product matches', () => {
    for (const category of ['treats', 'gifts', 'snacks', 'care', 'budget', 'five_pack', 'chicken', 'christmas', 'group_buy', 'gifts_custom', 'weekly'] as const) {
      assert.deepEqual(lineShopDetailInListing('101', category, [partner])?.candidates, []);
      assert.equal(lineShopDetailInListing('102', category, [partner]), undefined);
    }
    for (const nonPartner of [{ ...partner, tags: [] }, { ...partner, id: '999' }]) {
      assert.deepEqual(lineShopDetailInListing('101', 'all', [nonPartner])?.candidates, []);
    }
    const duplicate = { ...partner, variants: [...partner.variants!, partner.variants![1]!] };
    assert.deepEqual(lineShopDetailInListing('101', 'all', [duplicate])?.candidates.map(p => p.variantId), ['104']);
    assert.deepEqual(lineShopDetailInListing('101', 'all', [partner, { ...partner, id: '999', variantId: '102' }])?.candidates.map(p => p.variantId), ['104']);
  });
  it('uses unique active tier results, with an explicit retry on a changed primary', () => {
    const snapshot = lineShopDetailInListing('101', 'all', [partner])!;
    const rows = (ids: string[]) => uniqueLineShopDetailTierIds(ids.map(shopifyVariantId => ({ shopifyVariantId })));
    assert.deepEqual(resolveLineShopDetailOptions(snapshot, rows(['101', '102', '104', '104'])), {
      kind: 'ready', choices: [snapshot.candidates[0]], hasOtherSpecs: true,
    });
    assert.deepEqual(resolveLineShopDetailOptions(snapshot, rows(['101', '101', '102'])), { kind: 'retry', reason: 'changed' });
    assert.deepEqual(resolveLineShopDetailOptions(snapshot, rows(['102'])), { kind: 'retry', reason: 'changed' });
    assert.deepEqual(resolveLineShopDetailOptions(snapshot, rows(['101'])), { kind: 'ready', choices: [], hasOtherSpecs: true });
  });
  it('keeps invalid IDs from starting a fetch and distinguishes catalog failures', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('isolated feed unavailable'); });
    assert.equal(await getLineShopProductDetailSnapshot('bad', 'chicken'), undefined);
    assert.equal(fetch.mock.calls.length, 0);
    await assert.rejects(getLineShopProductDetailSnapshot('101', 'chicken'), /暫時無法讀取/);
    assert.equal(fetch.mock.calls.length, 1);
  });
});

it('keeps the original representative selection when the first specification sells out', () => {
  const fixture = {
    id: '16086566371705', title: '合作商品', handle: 'partner', tags: ['fm-partner-v2'],
    variants: [
      { id: '101', title: 'A', price: 150, available: false },
      { id: '102', title: 'B', price: 350, available: true },
      { id: '103', title: 'C', price: 450, available: true },
    ],
  };
  const available = normalizeShopifyProducts({ products: [fixture] });
  assert.equal(available[0]?.variantId, '102');
  assert.equal(available[0]?.price, 350);
  assert.equal(lineShopDetailInListing('101', 'all', available), undefined);
  const snapshot = lineShopDetailInListing('102', 'all', available)!;
  assert.deepEqual(snapshot.product, findLineShopProductInListing('102', 'all', available));
  assert.deepEqual(snapshot.candidates.map(p => [p.variantId, p.price]), [['103', 450]]);
  const soldOut = normalizeShopifyProducts({ products: [{ ...fixture, variants: fixture.variants.map(v => ({ ...v, available: false })) }] });
  assert.equal(lineShopDetailInListing('102', 'all', soldOut), undefined);
});
