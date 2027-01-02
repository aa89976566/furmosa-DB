import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planCounterSale } from '@/lib/pos/counter-sale-plan';
import { unitPriceForTierSale } from '@/lib/merchant-product-tier';
import {
  filterCounterItems,
  counterSearchMetadata,
  counterStockDisplaySpec,
  resolveCounterSellStock,
  type CounterCatalogItem,
} from '@/lib/pos/counter-catalog-view';

const priced = [
  {
    productId: 'p1',
    tierId: 't1',
    name: '雞肉丁凍乾',
    price: 255,
    priceTiers: [{ price: 255 }],
    suggestedPrice: 255,
    commissionMode: 'percent',
    commissionValue: 20,
    stock: 3,
  },
];

describe('planCounterSale', () => {
  it('uses the authoritative tier price for both display and checkout', () => {
    const tiers = [
      { id: '30', price: 90, weightGrams: 30, unit: '包', unitQty: 1, notes: null },
      { id: '50', price: 150, weightGrams: 50, unit: '包', unitQty: 1, notes: null },
    ];
    for (const hasMerchantRule of [true, false]) {
      const unitPrice = unitPriceForTierSale(tiers, '50', { suggestedPrice: 90, hasMerchantRule });
      assert.equal(unitPrice, 150);
      const plan = planCounterSale([{ productId: 'p1', tierId: 't1', qty: 2 }], [{ ...priced[0]!, price: 90, priceTiers: tiers, unitPrice }]);
      assert.equal(plan[0]?.unitPrice, 150);
      assert.equal(plan[0]?.commissionAmount, 60);
      assert.equal(plan[0]?.companyRevenue, 240);
    }
  });
  it('fail closed when qty exceeds stock', () => {
    assert.throws(
      () => planCounterSale([{ productId: 'p1', tierId: 't1', qty: 4 }], priced),
      /庫存不足/,
    );
  });

  it('uses merchant suggested price and snapshots commission', () => {
    const planned = planCounterSale([{ productId: 'p1', tierId: 't1', qty: 2 }], priced);
    assert.equal(planned[0]?.unitPrice, 255);
    assert.equal(planned[0]?.commissionAmount, 102);
    assert.equal(planned[0]?.balanceAfter, 1);
  });

  it('rejects an empty ticket', () => {
    assert.throws(() => planCounterSale([], priced), /本單是空的/);
  });
});

describe('resolveCounterSellStock', () => {
  it('sells against the legacy empty tier when that is where stock lives', () => {
    const resolved = resolveCounterSellStock({
      listedTierId: 'tier-50g',
      isDefaultTier: true,
      exactStock: undefined,
      legacyStock: 3,
      legacyTierId: '',
    });
    assert.equal(resolved.stock, 3);
    assert.equal(resolved.sellTierId, '');
  });

  it('keeps the listed tier when an exact stock row exists', () => {
    const resolved = resolveCounterSellStock({
      listedTierId: 'tier-50g',
      isDefaultTier: true,
      exactStock: 0,
      legacyStock: 3,
      legacyTierId: '',
    });
    assert.equal(resolved.stock, 0);
    assert.equal(resolved.sellTierId, 'tier-50g');
  });

  it('does not borrow legacy stock for a non-default tier', () => {
    const resolved = resolveCounterSellStock({
      listedTierId: 'tier-100g',
      isDefaultTier: false,
      exactStock: undefined,
      legacyStock: 3,
      legacyTierId: '',
    });
    assert.equal(resolved.stock, 0);
    assert.equal(resolved.sellTierId, 'tier-100g');
  });
});

describe('filterCounterItems', () => {
  const items: CounterCatalogItem[] = [
    {
      key: 'p1::t1',
      productId: 'p1',
      tierId: 't1',
      name: '雞肉丁凍乾',
      specLabel: '50g',
      category: 'freeze_dried',
      categoryLabel: '凍乾',
      unitPrice: 255,
      stock: 3,
      imageUrl: null,
      unit: '包',
    },
    {
      key: 'p2::t1',
      productId: 'p2',
      tierId: 't1',
      name: '原味雞霸',
      specLabel: null,
      category: 'treats',
      categoryLabel: '零食',
      unitPrice: 89,
      stock: 2,
      imageUrl: null,
      unit: '包',
    },
  ];

  it('filters by search and category', () => {
    assert.equal(filterCounterItems(items, '雞霸', 'all').length, 1);
    assert.equal(filterCounterItems(items, '', 'freeze_dried')[0]?.name, '雞肉丁凍乾');
  });
});

describe('雞霸口味與包裝搜尋', () => {
  const products: CounterCatalogItem[] = [
    ['a', '雞霸｜雞肉原味（一般裝）'],
    ['b', '雞霸｜牛肉紫薯'],
    ['c', '雞霸｜羊肉蘋果'],
    ['d', '雞霸｜雞肉原味 雙片裝・限量'],
    ['e', '雞霸｜牛肉紫薯 雙片裝・限量'],
    ['f', '雞霸｜羊肉蘋果 雙片裝・限量'],
  ].map(([id, name]) => ({
    key: id + '::50',
    productId: id!,
    tierId: '50',
    name: name!,
    specLabel: '50g',
    category: 'treats',
    categoryLabel: '零食',
    unitPrice: 165,
    stock: 2,
    imageUrl: null,
    unit: '包',
  }));

  it('combines flavor and size regardless of input order', () => {
    assert.deepEqual(filterCounterItems(products, '牛肉紫薯 50g', 'all').map(p => p.productId), ['b', 'e']);
    assert.deepEqual(filterCounterItems(products, '５０ 克 羊肉蘋果', 'all').map(p => p.productId), ['c', 'f']);
    assert.deepEqual(filterCounterItems(products, '雞肉原味 一般裝', 'all').map(p => p.productId), ['a']);
  });

  it('matches alternate two-piece wording without including regular packs', () => {
    assert.deepEqual(filterCounterItems(products, '兩片裝', 'all').map(p => p.productId), ['d', 'e', 'f']);
    assert.deepEqual(filterCounterItems(products, '牛肉紫薯 二片裝 50 g', 'all').map(p => p.productId), ['e']);
    assert.deepEqual(filterCounterItems(products, '羊肉蘋果 雙片裝', 'all').map(p => p.productId), ['f']);
  });

  it('never expands beyond provided store catalog or selected category', () => {
    assert.equal(filterCounterItems(products.slice(0, 1), '牛肉紫薯', 'all').length, 0);
    assert.equal(filterCounterItems(products, '雞霸 50g', 'freeze_dried').length, 0);
    assert.equal(filterCounterItems(products, '雞肉原味 牛肉紫薯', 'all').length, 0);
    assert.equal(filterCounterItems(products, '  ', 'all').length, 6);
  });
});

describe('POS exact tier SKU, flavour aliases and legacy stock boundaries', () => {
  const item = (id: string, variantName: string, sku: string, status = 'active', soldTierId = id): CounterCatalogItem => {
    const meta = counterSearchMetadata({
      productName: '雞霸', productSku: 'PRODUCT-01', productCode: 'PROD-01',
      productSourceSku: 'CK-01', soldTierId, specLabel: '50g',
      tier: { id, status, sku, shopifySku: 'WEB-' + sku, variantName },
    });
    return { key: id, productId: 'p', tierId: soldTierId, name: '雞霸', category: 'treats',
      categoryLabel: '零食', unitPrice: 200, stock: 2, imageUrl: null, unit: '包', ...meta };
  };
  const b = item('b', '牛肉紫薯', 'BEEF-50');
  const s = item('s', '羊肉蘋果', 'LAMB-50');
  const archived = item('x', '舊規格', 'ARCH-50', 'archived');
  const legacy = item('l', '牛肉紫薯', 'GUESS-50', 'active', '');
  const rows = [b, s, archived, legacy];

  it('uses the exact allowed SKU and variant name, keeping weights and categories', () => {
    assert.deepEqual(filterCounterItems(rows, '牛紫薯 50克', 'all').map(x => x.key), ['b']);
    assert.deepEqual(filterCounterItems(rows, '羊蘋果 ５０ 公克', 'all').map(x => x.key), ['s']);
    assert.deepEqual(filterCounterItems(rows, 'WEB-BEEF-50', 'all').map(x => x.key), ['b']);
    assert.deepEqual(filterCounterItems(rows, 'LAMB-50 牛紫薯', 'all'), []);
    assert.deepEqual(filterCounterItems(rows, '牛紫薯', 'freeze_dried'), []);
    assert.deepEqual(filterCounterItems(rows.slice(1), '牛紫薯', 'all'), []);
    assert.equal(b.specLabel, '牛肉紫薯 · 50g');
    assert.equal(b.searchSku, 'BEEF-50');
    assert.equal(b.searchSkuKind, 'tier');
    assert.equal(filterCounterItems(rows, 'PRODUCT-01', 'all').length, 4);
    assert.equal(filterCounterItems(rows, '', 'all').length, 4);
  });

  it('does not present archived or unresolved stock as an exact variant SKU', () => {
    assert.deepEqual(filterCounterItems(rows, 'ARCH-50', 'all'), []);
    assert.deepEqual(filterCounterItems(rows, 'GUESS-50', 'all'), []);
    assert.equal(archived.specLabel, '50g');
    assert.equal(legacy.specLabel, '50g');
    assert.equal(archived.searchSkuKind, 'product');
    assert.equal(legacy.searchSku, 'PRODUCT-01');
    assert.equal(item('d', 'Default Title', 'D-50').specLabel, '50g');
    assert.equal(item('w', '牛肉紫薯 50g', 'W-50').specLabel, '牛肉紫薯 50g');
  });
});

describe('POS legacy stock display only', () => {
  it('shows an unallocated stock pricing warning without claiming a verified tier', () => {
    const stock = resolveCounterSellStock({ listedTierId: 'tier-30g', isDefaultTier: true,
      exactStock: undefined, legacyStock: 2, legacyTierId: '' });
    const meta = counterSearchMetadata({
      productName: '牛肉地瓜', productSku: 'FUR-0001', productCode: 'PROD-0001',
      soldTierId: stock.sellTierId, specLabel: '30g',
      tier: { id: 'tier-30g', status: 'active', sku: 'BF-02-30G', shopifySku: 'BF-02-30G', variantName: null },
    });
    const specLabel = counterStockDisplaySpec({ specLabel: meta.specLabel, listedTierId: 'tier-30g',
      sellTierId: stock.sellTierId, legacyTierId: '' });
    assert.equal(specLabel, '未分規格 · 暫按 30g 計價');
    assert.equal(meta.specLabel, '30g');
    assert.equal(meta.searchSkuKind, 'product');
    const item: CounterCatalogItem = { key: 'p::legacy', productId: 'p', tierId: stock.sellTierId,
      name: '牛肉地瓜', category: 'treats', categoryLabel: '零食', unitPrice: 180, stock: stock.stock,
      imageUrl: null, unit: '包', ...meta, specLabel };
    assert.deepEqual(filterCounterItems([item], '未分規格', 'all'), [item]);
    assert.deepEqual(filterCounterItems([item], '牛肉地瓜 30克', 'all'), [item]);
    assert.deepEqual(filterCounterItems([item], 'BF-02-30G', 'all'), []);
    const plan = planCounterSale([{ productId: 'p', tierId: stock.sellTierId, qty: 1 }],
      [{ productId: 'p', tierId: stock.sellTierId, name: item.name, specLabel: meta.specLabel,
        price: 180, priceTiers: [{ price: 180 }], suggestedPrice: 160, unitPrice: 180,
        commissionMode: 'percent', commissionValue: 20, stock: stock.stock }]);
    assert.equal(plan[0]?.unitPrice, 180);
    assert.equal(plan[0]?.commissionAmount, 36);
    assert.equal(plan[0]?.companyRevenue, 144);
    assert.equal(plan[0]?.specLabel, '30g');
    assert.equal(plan[0]?.tierId, '');
  });

  it('keeps exact stock, archived exact stock and genuinely untiered products unchanged', () => {
    assert.equal(counterStockDisplaySpec({ specLabel: '50g', listedTierId: 't', sellTierId: 't', legacyTierId: '' }), '50g');
    assert.equal(counterStockDisplaySpec({ specLabel: '單支', listedTierId: 'archived', sellTierId: 'archived', legacyTierId: '' }), '單支');
    assert.equal(counterStockDisplaySpec({ specLabel: null, listedTierId: '', sellTierId: '', legacyTierId: '' }), null);
    assert.equal(counterStockDisplaySpec({ specLabel: null, listedTierId: 't', sellTierId: '', legacyTierId: '' }), '未分規格 · 暫按預設價計價');
  });
});
