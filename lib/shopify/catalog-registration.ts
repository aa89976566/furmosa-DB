import type { HqCatalogProduct, ShopifyCatalogProduct } from './catalog-sync';

export type ExistingRegistration = {
  productId: string; variantId: string; hqProductId: string; tierId: string;
  state: 'active' | 'draft' | 'review'; sku: string;
};

const id = (value: string | null | undefined) => {
  const match = value?.trim().match(/^(?:gid:\/\/shopify\/ProductVariant\/)?([1-9]\d*)$/);
  return match?.[1] ?? null;
};
const sku = (value: string | null | undefined) => value?.trim().toUpperCase() || null;

/** Registration coverage is separate from the parent-level sync plan.
 * Existing split parents or non-standard products must never be recreated.
 * Exact variant identity is required; a conflicting or retired claim is held,
 * not silently revived. No product, tier or inventory changes are implied.
 */
export function existingCatalogRegistrations(
  shopify: ShopifyCatalogProduct[], hq: HqCatalogProduct[],
): ExistingRegistration[] {
  const claims = new Map<string, Array<{ product: HqCatalogProduct; tier: HqCatalogProduct['priceTiers'][number] }>>();
  const skuClaims = new Map<string, Set<string>>();
  for (const product of hq) for (const tier of product.priceTiers) {
    const variantId = id(tier.shopifyVariantId);
    if (variantId) claims.set(variantId, [...(claims.get(variantId) ?? []), { product, tier }]);
    if (tier.status === 'archived') continue;
    for (const key of new Set([sku(tier.sku), sku(tier.shopifySku)])) {
      if (key) {
        const tiers = skuClaims.get(key) ?? new Set<string>();
        tiers.add(tier.id);
        skuClaims.set(key, tiers);
      }
    }
  }
  const liveSkuCounts = new Map<string, number>();
  for (const product of shopify) for (const variant of product.variants) {
    const key = sku(variant.sku);
    if (key) liveSkuCounts.set(key, (liveSkuCounts.get(key) ?? 0) + 1);
  }
  const result: ExistingRegistration[] = [];
  for (const product of shopify) for (const variant of product.variants) {
    const variantId = id(variant.id);
    const key = sku(variant.sku);
    if (!variantId || !key) continue;
    const matches = (claims.get(variantId) ?? []).filter(row => row.tier.status !== 'archived');
    if (!matches.length) continue;
    const { product: parent, tier } = matches[0]!;
    const unique = matches.length === 1 && liveSkuCounts.get(key) === 1 && (skuClaims.get(key)?.size ?? 0) === 1;
    const exact = unique && tier.status === 'active' && sku(tier.shopifySku) === key;
    const state = exact && parent.status === 'active' ? 'active'
      : exact && parent.status === 'draft' ? 'draft' : 'review';
    // A review entry is evidence of an existing identity claim, not a valid link.
    result.push({ productId: product.id, variantId: variant.id, hqProductId: parent.id,
      tierId: tier.id, sku: variant.sku!, state });
  }
  return result;
}

/** Legacy procurement evidence can explain a missing profile without treating
 * a quote/recipe as an actual paid cost or granting activation permission. */
export function missingProfileReason(product: ShopifyCatalogProduct) {
  const raw = product.content?.fields['custom.procurement_record'];
  if (!raw) return 'PROFILE_REQUIRED';
  try {
    const record = JSON.parse(raw);
    const quote = record?.procurement;
    const average = quote?.average_goods_cost_per_pack_twd;
    const map = record?.variant_map;
    if (typeof average === 'number' && Number.isFinite(average) && average > 0 &&
        Array.isArray(map) && map.some(row => product.variants.some(variant =>
          id(row?.shopify_variant_id) !== null && id(row.shopify_variant_id) === id(variant.id) &&
          sku(row?.sku) !== null && sku(row.sku) === sku(variant.sku)))) return 'PROFILE_REQUIRED_WITH_COST_EVIDENCE';
    if (Array.isArray(record?.components) && record.components.length && record?.charityPartner?.source)
      return 'PROFILE_REQUIRED_WITH_COMPONENT_EVIDENCE';
  } catch { /* Malformed or unknown source is not evidence. */ }
  return 'PROFILE_REQUIRED';
}
