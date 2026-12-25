import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyShopifyLines,
  foldSku,
  matchShopifyLineToTier,
  readShopifyVariantId,
  resolveTierCommercialBasis,
  type MatchableTier,
  type TierCatalogProduct,
} from '@/lib/shopify/match-product-tier';
import { BB_BUNDLE_VARIANTS } from '@/lib/shopify/bundle-contents';

const LARGE_VARIANT = '900719925474099312345';

function tier(overrides: Partial<MatchableTier> = {}): MatchableTier {
  return {
    id: 'tier-1',
    productId: 'product-1',
    sku: 'FD-01',
    shopifyVariantId: null,
    shopifySku: null,
    status: 'active',
    weightGrams: 30,
    unit: '克',
    unitQty: 1,
    price: 84,
    defaultWholesaleUnitPrice: 50,
    defaultConsignmentCommissionMode: 'percent',
    defaultConsignmentCommissionValue: 2000,
    ...overrides,
  };
}

function product(overrides: Partial<TierCatalogProduct> = {}): TierCatalogProduct {
  const row: TierCatalogProduct = {
    id: 'product-1',
    sku: 'HQ-01',
    sourceSku: 'FD-01',
    name: '鴨喉嚨',
    unit: '包',
    businessTier: 'premium',
    priceTiers: [tier()],
    ...overrides,
  };
  row.priceTiers = row.priceTiers.map((entry) => ({ ...entry, productId: row.id }));
  return row;
}

describe('Shopify tier matcher', () => {
  it('keeps variant ids as strings, including values past the safe integer limit', () => {
    assert.deepEqual(readShopifyVariantId(LARGE_VARIANT), { present: true, id: LARGE_VARIANT });
    assert.equal(readShopifyVariantId(LARGE_VARIANT).id, LARGE_VARIANT);
    assert.equal(Number.isSafeInteger(Number(LARGE_VARIANT)), false);
    assert.deepEqual(readShopifyVariantId(Number.MAX_SAFE_INTEGER + 2), { present: true, id: null });
  });

  it('matches one active variant binding and rejects missing, duplicate, inactive, and another product', () => {
    const bound = product({ priceTiers: [tier({ shopifyVariantId: LARGE_VARIANT, sku: 'OTHER' })] });
    assert.equal(matchShopifyLineToTier({ variant_id: LARGE_VARIANT, sku: 'NO-SKU' }, [bound]).outcome, 'match');
    assert.equal(matchShopifyLineToTier({ variant_id: '404', sku: 'FD-01' }, [bound]).outcome, 'match');
    const duplicate = product({
      priceTiers: [
        tier({ id: 'a', shopifyVariantId: '7' }),
        tier({ id: 'b', shopifyVariantId: '7', weightGrams: 50 }),
      ],
    });
    assert.equal(matchShopifyLineToTier({ variant_id: '7' }, [duplicate]).reason, 'duplicate');
    const inactive = product({ priceTiers: [tier({ shopifyVariantId: '7', status: 'archived' })] });
    assert.equal(matchShopifyLineToTier({ variant_id: '7', sku: 'FD-01' }, [inactive]).reason, 'inactive');
    const other = product({ id: 'product-2', sku: 'HQ-02', sourceSku: 'ZZ-02', priceTiers: [tier({ id: 'other', productId: 'product-2', shopifyVariantId: '7', sku: 'ZZ-02' })] });
    const home = product();
    assert.equal(matchShopifyLineToTier({ variant_id: '7', sku: 'FD-01' }, [home, other]).reason, 'other_product');
  });

  it('falls back to a unique active SKU when a variant id is present but unbound', () => {
    const decision = matchShopifyLineToTier({ variant_id: LARGE_VARIANT, sku: 'FD-01' }, [product()]);
    assert.equal(decision.outcome, 'match');
    if (decision.outcome === 'match') assert.equal(decision.reason, 'sku');

    const second = product({ id: 'product-2', sku: 'HQ-02', sourceSku: 'FD-01', priceTiers: [tier({ id: 'tier-2', productId: 'product-2' })] });
    const ambiguous = matchShopifyLineToTier({ variant_id: LARGE_VARIANT, sku: 'FD-01' }, [product(), second]);
    assert.equal(ambiguous.outcome, 'review');
    if (ambiguous.outcome === 'review') assert.equal(ambiguous.reason, 'ambiguous');

    const blank = matchShopifyLineToTier({ variant_id: LARGE_VARIANT, sku: '' }, [product()]);
    assert.equal(blank.outcome, 'review');
    if (blank.outcome === 'review') assert.equal(blank.reason, 'unbound');
  });

  it('maps both 貝貝 bundle variants by exact Variant ID and SKU', () => {
    const bundle = product({
      id: 'bb-bundle',
      sku: 'FUR-0043',
      sourceSku: 'BB-BUNDLE',
      name: '貝貝團購好友限定優惠',
      unit: '組',
      priceTiers: BB_BUNDLE_VARIANTS.map((variant, index) =>
        tier({
          id: `bb-tier-${index}`,
          productId: 'bb-bundle',
          sku: variant.shopifySku,
          shopifySku: variant.shopifySku,
          shopifyVariantId: variant.shopifyVariantId,
          weightGrams: null,
          unit: '組',
          price: index === 0 ? 319 : 339,
        }),
      ),
    });

    for (const variant of BB_BUNDLE_VARIANTS) {
      const exact = matchShopifyLineToTier(
        { variant_id: variant.shopifyVariantId, sku: variant.shopifySku },
        [bundle],
      );
      assert.equal(exact.outcome, 'match');
      if (exact.outcome === 'match') assert.equal(exact.reason, 'variant_id');

      const recreatedVariant = matchShopifyLineToTier(
        { variant_id: '99999999999999', sku: variant.shopifySku },
        [bundle],
      );
      assert.equal(recreatedVariant.outcome, 'match');
      if (recreatedVariant.outcome === 'match') assert.equal(recreatedVariant.reason, 'sku');
    }
  });

  it('matches canonical source SKU plus tier dimension without Shopify-specific binding', () => {
    const multi = product({
      sourceSku: 'DK-01',
      priceTiers: [
        tier({ id: 'tier-30', productId: 'product-1', weightGrams: 30, sku: null, shopifySku: null }),
        tier({ id: 'tier-50', productId: 'product-1', weightGrams: 50, sku: null, shopifySku: null }),
      ],
    });
    const decision = matchShopifyLineToTier({ sku: 'DK-01-50G' }, [multi]);
    assert.equal(decision.outcome, 'match');
    if (decision.outcome === 'match') assert.equal(decision.tier.id, 'tier-50');
  });

  it('uses only explicit chicken-fillet title aliases when variant and SKU cannot resolve', () => {
    const jiba = product({
      sourceSku: 'CK-05',
      name: '原味雞霸',
      priceTiers: [tier({ id: 'jiba-tier', productId: 'product-1', sku: null, shopifySku: null })],
    });
    const byTitle = matchShopifyLineToTier(
      { variant_id: '404', sku: '', title: '◈嚎大大◇雞霸' },
      [jiba],
    );
    assert.equal(byTitle.outcome, 'match');
    if (byTitle.outcome === 'match') {
      assert.equal(byTitle.reason, 'title_alias');
      assert.equal(byTitle.productId, 'product-1');
    }

    for (const sku of ['FUR-0562', 'FUR-0563']) {
      assert.equal(matchShopifyLineToTier({ variant_id: '404', sku, title: '◈嚎大大◈雞霸' }, [jiba]).outcome, 'review');
      assert.equal(matchShopifyLineToTier({ sku, title: '◈嚎大大◈雞霸' }, [jiba]).outcome, 'review');
    }

    assert.equal(matchShopifyLineToTier({ variant_id: '404', sku: '', title: '◈嚎大大◈雞霸', variant_title: '限量版｜牛肉紫薯（兩片裝）' }, [jiba]).outcome, 'review');
    const unknown = matchShopifyLineToTier(
      { variant_id: '404', sku: '', title: '雞肉凍乾' },
      [jiba],
    );
    assert.equal(unknown.outcome, 'review');

    const carrotTitle = matchShopifyLineToTier(
      { variant_id: '404', sku: '', title: '胡蘿蔔雞霸' },
      [jiba],
    );
    assert.equal(carrotTitle.outcome, 'review');
  });

  it('keeps separately bound limited chicken-fillet variants distinct despite the same source title', () => {
    const original = product({ sourceSku: 'CK-05', sku: 'FUR-0002', priceTiers: [tier({ id: 'legacy', sku: 'CK-05', shopifyVariantId: '56882074452345' })] });
    const duoChicken = product({ id: 'duo-chicken', sku: 'FUR-0562', sourceSku: null, priceTiers: [tier({ id: 'duo-chicken-tier', sku: 'FUR-0562', shopifyVariantId: '68540528296313' })] });
    const duoBeef = product({ id: 'duo-beef', sku: 'FUR-0563', sourceSku: null, priceTiers: [tier({ id: 'duo-beef-tier', sku: 'FUR-0563', shopifyVariantId: '68540528329081' })] });
    const result = classifyShopifyLines([
      { sku: 'FUR-0563', variant_id: '68540528329081', title: '◈嚎大大◈雞霸' },
      { sku: 'FUR-0562', variant_id: '68540528296313', title: '◈嚎大大◈雞霸' },
    ], [original, duoChicken, duoBeef]);
    assert.equal(result.status, 'resolved');
    assert.deepEqual(result.matches.map(match => [match.productId, match.tier.id]), [['duo-beef', 'duo-beef-tier'], ['duo-chicken', 'duo-chicken-tier']]);
  });

  it('case-folds a unique SKU only when no variant id exists, and keeps FD-01 distinct from FD01', () => {
    assert.equal(foldSku(' FD-01 '), 'fd-01');
    assert.notEqual(foldSku('FD-01'), foldSku('FD01'));
    const catalog = [product()];
    assert.equal(matchShopifyLineToTier({ sku: ' fd-01 ' }, catalog).outcome, 'match');
    assert.equal(matchShopifyLineToTier({ sku: 'FD01' }, catalog).reason, 'missing');
    assert.equal(matchShopifyLineToTier({ sku: '   ' }, catalog).reason, 'blank');
    const second = product({ id: 'product-2', sku: 'HQ-02', sourceSku: 'FD-01', priceTiers: [tier({ id: 'tier-2', productId: 'product-2' })] });
    assert.equal(matchShopifyLineToTier({ sku: 'FD-01' }, [product(), second]).reason, 'ambiguous');
  });

  it('does not guess a tier for legacy products with zero or many tiers', () => {
    const none = product({ sku: 'LEGACY', sourceSku: 'LEGACY', priceTiers: [] });
    const many = product({
      sku: 'MULTI',
      sourceSku: 'MULTI',
      priceTiers: [tier({ id: 'a', sku: null }), tier({ id: 'b', sku: null, weightGrams: 50 })],
    });
    assert.equal(matchShopifyLineToTier({ sku: 'LEGACY' }, [none]).reason, 'missing');
    assert.equal(matchShopifyLineToTier({ sku: 'MULTI' }, [many]).reason, 'missing');
    const safe = product({ priceTiers: [tier({ sku: null })] });
    assert.equal(matchShopifyLineToTier({ sku: 'FD-01' }, [safe]).outcome, 'match');
  });

  it('keeps a whole order in review when any line is unresolved', () => {
    const classified = classifyShopifyLines(
      [{ sku: 'FD-01' }, { variant_id: '404', sku: '' }],
      [product()],
    );
    assert.equal(classified.status, 'review');
    assert.equal(classified.matches.length, 0);
    assert.equal(classified.issues.length, 1);
  });

  it('uses the merchant tier exception, then the tier default, and never premium', () => {
    const row = tier();
    const exception = resolveTierCommercialBasis({
      businessTier: 'premium',
      kind: 'consignment',
      tier: row,
      merchantTierException: { tierId: row.id, mode: 'amount', value: 12 },
    });
    assert.equal(exception?.commercialRuleSource, 'merchant_exception');
    assert.equal(exception?.appliedCommercialValue, 12);
    const fallback = resolveTierCommercialBasis({ businessTier: 'premium', kind: 'consignment', tier: row, merchantTierException: null });
    assert.equal(fallback?.commercialRuleSource, 'product_default');
    assert.equal(fallback?.appliedCommercialValue, 2000);
    const otherTier = resolveTierCommercialBasis({
      businessTier: 'premium',
      kind: 'wholesale',
      tier: row,
      merchantTierException: { tierId: 'someone-else', mode: 'fixed_price', value: 1 },
    });
    assert.equal(otherTier?.appliedCommercialValue, 50);
    const missing = resolveTierCommercialBasis({
      businessTier: 'premium',
      kind: 'consignment',
      tier: tier({ defaultConsignmentCommissionMode: null, defaultConsignmentCommissionValue: null }),
      merchantTierException: null,
    });
    assert.equal(missing, null);
  });
});
