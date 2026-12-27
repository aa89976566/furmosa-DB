import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planCounterSale } from '@/lib/pos/counter-sale-plan';
import { unitPriceForTierSale } from '@/lib/merchant-product-tier';
import {
  filterCounterItems,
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
