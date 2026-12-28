import { canonicalTierSku } from '@/lib/products/canonical-sku';

export type ShopifyCatalogVariant = {
  id: string;
  title: string;
  sku: string | null;
  price: number;
};

export type ShopifyCatalogProduct = {
  id: string;
  title: string;
  status: 'ACTIVE' | 'DRAFT' | 'ARCHIVED' | 'UNLISTED';
  publishedAt?: string | null;
  content?: { description: string; imageUrl: string | null; productType: string; fields: Record<string, string> };
  variants: ShopifyCatalogVariant[];
};

export type HqCatalogTier = {
  id: string;
  status: string;
  sku: string | null;
  shopifySku: string | null;
  shopifyVariantId: string | null;
  weightGrams: number | null;
  unit: string;
  unitQty: number;
  price: number;
};

export type HqCatalogProduct = {
  id: string;
  productId: string;
  name: string;
  status: string;
  price: number;
  sourceSku: string | null;
  description?: string | null;
  imageUrl?: string | null;
  priceTiers: HqCatalogTier[];
};

export type CatalogTierUpdate = {
  tierId: string;
  productId: string;
  shopifyProductId: string;
  sku: string;
  shopifySku: string;
  shopifyVariantId: string;
  price: number;
  status: 'active';
};

export type CatalogProductUpdate = {
  productId: string;
  shopifyProductId: string;
  name: string;
  price: number;
  status: 'active' | 'draft' | 'inactive';
  description?: string;
  imageUrl?: string | null;
};

export type CatalogSyncPlan = {
  tierUpdates: CatalogTierUpdate[];
  productUpdates: CatalogProductUpdate[];
  tierArchives: Array<{ tierId: string; productId: string; reason: 'not_in_shopify' }>;
  unmatchedShopifyVariants: Array<{
    productId: string; productTitle: string; productStatus: ShopifyCatalogProduct['status'];
    variantId: string; variantTitle: string; sku: string; price: number;
  }>;
  conflicts: Array<{ code: string; message: string; ids: string[] }>;
  blankShopifyVariants: Array<{
    productId: string; productTitle: string; productStatus: ShopifyCatalogProduct['status'];
    variantId: string; variantTitle: string; price: number;
  }>;
  unmatchedHqTiers: Array<{ productId: string; productName: string; tierId: string; reason: 'missing_identity' | 'no_shopify_match' | 'conflict' }>;
  ignoredBlankShopifySkus: number;
};

function fold(value: string | null | undefined) {
  const normalized = value?.trim().toUpperCase() ?? '';
  return normalized || null;
}

function numericVariantId(value: string) {
  const tail = value.trim().split('/').pop() ?? '';
  return /^\d+$/.test(tail) ? tail : value.trim();
}

function hqStatus(status: ShopifyCatalogProduct['status']): CatalogProductUpdate['status'] {
  if (status === 'ACTIVE') return 'active';
  if (status === 'DRAFT' || status === 'UNLISTED') return 'draft';
  return 'inactive';
}

const VERIFIED_HQ_TIER_SKU_ALIASES: Readonly<Record<string, string>> = {
  '雞肉南瓜乾|30g': 'CRISPY-CHICKEN-PUMPKIN-30',
  '雞肉南瓜乾|50g': 'CRISPY-CHICKEN-PUMPKIN-50',
  '雞肉南瓜乾|100g': 'CRISPY-CHICKEN-PUMPKIN-100',
  '鵪鶉凍乾|1隻': 'CRUMBLY-QUAIL-1',
  '鵪鶉凍乾|3隻': 'CRUMBLY-QUAIL-3',
  '鵪鶉凍乾|5隻': 'CRUMBLY-QUAIL-5',
  '雞柳條凍乾 40g|40g': 'QIQI-D01-CHK-002',
  '雞腿柱肉凍乾 40g|40g': 'QIQI-D01-CHK-003',
  '雞腿肉凍乾 40g|40g': 'QIQI-D01-CHK-004',
  '虱目魚凍乾 40g|40g': 'QIQI-D01-FSH-001',
  'QIQI｜鮮蝦凍乾 40g|40g': 'QIQI-D01-SHR-001',
};

function verifiedHqTierSku(product: HqCatalogProduct, tier: HqCatalogTier) {
  const dimension = tier.weightGrams != null ? `${tier.weightGrams}g` : `${tier.unitQty}${tier.unit}`;
  return VERIFIED_HQ_TIER_SKU_ALIASES[`${product.name}|${dimension}`] ?? null;
}

/**
 * Builds a conservative plan. It never guesses by title, weight, or price:
 * Shopify and HQ can only meet through an exact, unique SKU/variant identity.
 */
export function planShopifyHqCatalogSync(
  shopifyProducts: ShopifyCatalogProduct[],
  hqProducts: HqCatalogProduct[],
): CatalogSyncPlan {
  const conflicts: CatalogSyncPlan['conflicts'] = [];
  const shopifyBySku = new Map<string, Array<{ product: ShopifyCatalogProduct; variant: ShopifyCatalogVariant }>>();
  const shopifyById = new Map<string, { product: ShopifyCatalogProduct; variant: ShopifyCatalogVariant }>();
  const blankShopifyVariants: CatalogSyncPlan['blankShopifyVariants'] = [];

  for (const product of shopifyProducts) {
    for (const variant of product.variants) {
      shopifyById.set(numericVariantId(variant.id), { product, variant });
      const sku = fold(variant.sku);
      if (!sku) {
        blankShopifyVariants.push({
          productId: product.id,
          productTitle: product.title,
          productStatus: product.status,
          variantId: variant.id,
          variantTitle: variant.title,
          price: variant.price,
        });
        continue;
      }
      const rows = shopifyBySku.get(sku) ?? [];
      rows.push({ product, variant });
      shopifyBySku.set(sku, rows);
    }
  }

  for (const [sku, rows] of shopifyBySku) {
    if (rows.length > 1) {
      conflicts.push({
        code: 'DUPLICATE_SHOPIFY_SKU',
        message: `Shopify SKU ${sku} 對應 ${rows.length} 個規格，不能自動同步`,
        ids: rows.map((row) => row.variant.id),
      });
    }
  }

  const candidates: Array<{
    hqProduct: HqCatalogProduct;
    tier: HqCatalogTier;
    shopifyProduct: ShopifyCatalogProduct;
    variant: ShopifyCatalogVariant;
  }> = [];

  for (const product of hqProducts) {
    const active = product.priceTiers.filter((tier) => tier.status !== 'archived');
    for (const tier of active) {
      // Once bound, a SKU rename must never move this tier to another variant.
      if (tier.shopifyVariantId) {
        const bound = shopifyById.get(numericVariantId(tier.shopifyVariantId));
        if (bound && fold(bound.variant.sku) && (shopifyBySku.get(fold(bound.variant.sku)!)?.length ?? 0) === 1) {
          candidates.push({ hqProduct: product, tier, shopifyProduct: bound.product, variant: bound.variant });
        } else {
          conflicts.push({ code: 'BOUND_VARIANT_UNAVAILABLE', message: `HQ 規格 ${tier.id} 的已綁定 Shopify 規格不存在或 SKU 不唯一，需確認後再同步`, ids: [tier.id, tier.shopifyVariantId] });
        }
        continue;
      }
      const identities = new Set(
        [tier.sku, tier.shopifySku, canonicalTierSku(product.sourceSku, tier, active.length), verifiedHqTierSku(product, tier)]
          .map(fold)
          .filter((value): value is string => Boolean(value)),
      );
      const hits = new Map<string, { product: ShopifyCatalogProduct; variant: ShopifyCatalogVariant }>();
      for (const identity of identities) {
        for (const row of shopifyBySku.get(identity) ?? []) hits.set(row.variant.id, row);
      }
      if (hits.size > 1) {
        conflicts.push({
          code: 'AMBIGUOUS_HQ_TIER',
          message: `HQ 規格 ${tier.id} 的身分欄位指向多個 Shopify 規格`,
          ids: [tier.id, ...hits.keys()],
        });
        continue;
      }
      const hit = [...hits.values()][0];
      if (hit) candidates.push({ hqProduct: product, tier, shopifyProduct: hit.product, variant: hit.variant });
    }
  }

  const byVariant = new Map<string, typeof candidates>();
  const byShopifyProduct = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    byVariant.set(candidate.variant.id, [...(byVariant.get(candidate.variant.id) ?? []), candidate]);
    byShopifyProduct.set(candidate.shopifyProduct.id, [...(byShopifyProduct.get(candidate.shopifyProduct.id) ?? []), candidate]);
  }

  const blockedTierIds = new Set<string>();
  for (const [variantId, rows] of byVariant) {
    const distinctTiers = new Set(rows.map((row) => row.tier.id));
    if (distinctTiers.size <= 1) continue;
    rows.forEach((row) => blockedTierIds.add(row.tier.id));
    conflicts.push({
      code: 'DUPLICATE_HQ_VARIANT_CLAIM',
      message: `Shopify 規格 ${variantId} 被多個 HQ 規格認領，需人工選擇保留項目`,
      ids: [variantId, ...distinctTiers],
    });
  }

  for (const [shopifyProductId, rows] of byShopifyProduct) {
    const distinctProducts = new Set(rows.map((row) => row.hqProduct.id));
    if (distinctProducts.size <= 1) continue;
    rows.forEach((row) => blockedTierIds.add(row.tier.id));
    conflicts.push({
      code: 'DUPLICATE_HQ_PRODUCT_CLAIM',
      message: `Shopify 商品 ${shopifyProductId} 被多個 HQ 商品認領，需人工選擇主要商品`,
      ids: [shopifyProductId, ...distinctProducts],
    });
  }

  const accepted = candidates.filter((candidate) => !blockedTierIds.has(candidate.tier.id));
  const tierUpdates: CatalogTierUpdate[] = accepted.flatMap(({ hqProduct, tier, shopifyProduct, variant }) => {
    // Unlisted products are readable identities, but must not trigger writes.
    if (shopifyProduct.status === 'UNLISTED') return [];
    const sku = fold(variant.sku)!;
    const shopifyVariantId = numericVariantId(variant.id);
    if (
      fold(tier.sku) === sku
      && fold(tier.shopifySku) === sku
      && tier.shopifyVariantId?.trim() === shopifyVariantId
      && tier.status === 'active'
    ) return [];
    return [{
      tierId: tier.id,
      productId: hqProduct.id,
      shopifyProductId: shopifyProduct.id,
      sku,
      shopifySku: sku,
      shopifyVariantId,
      price: tier.price,
      status: 'active',
    }];
  });

  const acceptedByHqProduct = new Map<string, typeof accepted>();
  for (const row of accepted) {
    acceptedByHqProduct.set(row.hqProduct.id, [...(acceptedByHqProduct.get(row.hqProduct.id) ?? []), row]);
  }

  const productUpdates: CatalogProductUpdate[] = [];
  const tierArchives: CatalogSyncPlan['tierArchives'] = [];
  for (const product of hqProducts) {
    const rows = acceptedByHqProduct.get(product.id) ?? [];
    const shopifyIds = new Set(rows.map((row) => row.shopifyProduct.id));
    if (shopifyIds.size !== 1) continue;
    const shopifyProduct = rows[0]!.shopifyProduct;
    if (shopifyProduct.status === 'UNLISTED') continue;
    const update = {
      productId: product.id,
      shopifyProductId: shopifyProduct.id,
      name: shopifyProduct.title,
      price: product.price,
      status: hqStatus(shopifyProduct.status),
      ...(shopifyProduct.content ? { description: shopifyProduct.content.description, imageUrl: shopifyProduct.content.imageUrl } : {}),
    } satisfies CatalogProductUpdate;
    if (product.name !== update.name || product.status !== update.status || product.price !== update.price ||
      (shopifyProduct.content && (product.description !== update.description || product.imageUrl !== update.imageUrl))) {
      productUpdates.push(update);
    }
    const matchedTierIds = new Set(rows.map((row) => row.tier.id));
    for (const tier of product.priceTiers) {
      if (tier.status === 'archived' || matchedTierIds.has(tier.id) || blockedTierIds.has(tier.id)) continue;
      tierArchives.push({ tierId: tier.id, productId: product.id, reason: 'not_in_shopify' });
    }
  }

  const acceptedTierIds = new Set(accepted.map((row) => row.tier.id));
  const unmatchedHqTiers: CatalogSyncPlan['unmatchedHqTiers'] = [];
  for (const product of hqProducts) {
    const active = product.priceTiers.filter((tier) => tier.status !== 'archived');
    for (const tier of active) {
      if (acceptedTierIds.has(tier.id)) continue;
      const identities = [tier.sku, tier.shopifySku, canonicalTierSku(product.sourceSku, tier, active.length), verifiedHqTierSku(product, tier)]
        .map(fold)
        .filter((value): value is string => Boolean(value));
      unmatchedHqTiers.push({
        productId: product.id,
        productName: product.name,
        tierId: tier.id,
        reason: blockedTierIds.has(tier.id) ? 'conflict' : identities.length === 0 ? 'missing_identity' : 'no_shopify_match',
      });
    }
  }

  const claimedShopifyVariants = new Set(accepted.map((row) => row.variant.id));
  const unmatchedShopifyVariants = shopifyProducts.flatMap((product) =>
    product.variants.flatMap((variant) => {
      const sku = fold(variant.sku);
      if (!sku || claimedShopifyVariants.has(variant.id)) return [];
      return [{
        productId: product.id, productTitle: product.title, productStatus: product.status,
        variantId: variant.id, variantTitle: variant.title, sku, price: variant.price,
      }];
    }),
  );

  return {
    tierUpdates,
    productUpdates,
    tierArchives,
    unmatchedShopifyVariants,
    conflicts,
    blankShopifyVariants,
    unmatchedHqTiers,
    ignoredBlankShopifySkus: blankShopifyVariants.length,
  };
}
