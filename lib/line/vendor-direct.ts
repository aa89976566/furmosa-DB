import type { LineShopProduct } from './shop-catalog';
export const CATSHOME_PRODUCT_ID = '16104969306489';
const DIRECT_IDS = ['68622234321273', '68622234354041'] as const;
// 2027-01-01: owner explicitly confirmed commercial use; pin the verified 6L pack, not arbitrary future catalog media.
export const CATSHOME_APPROVED_IMAGE = 'https://cdn.shopify.com/s/files/1/0989/6316/1465/files/W1siZiIsIjE5MDA3L3Byb2R1Y3RzLzczNzc0MzIxLzE3OTQ2MzgwODFfOTY0NTAwNWRjYzUzZWFhYmRiZWEucG5nIl0sWyJwIiwidGh1bWIiLCI2MDB4NjAwIl1d.png?v=1798838136';
export function vendorDirectApprovedImage(product: LineShopProduct): string | null {
  return product.id === CATSHOME_PRODUCT_ID && isVendorDirectVariantId(product.variantId) ? CATSHOME_APPROVED_IMAGE : null;
}
export function isVendorDirectVariantId(id: string): boolean {
  return DIRECT_IDS.some(value => value === id);
}
export function isVendorDirectProduct(product: LineShopProduct): boolean {
  return product.id === CATSHOME_PRODUCT_ID || isVendorDirectVariantId(product.variantId);
}
export function vendorDirectWebsitePath(id: string): string | null {
  // Select the exact variant without constructing a new checkout or preloading a cart.
  return isVendorDirectVariantId(id) ? '/products/catshome-natural-tofu-litter?variant=' + id : null;
}
export function vendorDirectWebsiteProducts(product: LineShopProduct): LineShopProduct[] {
  if (product.id !== CATSHOME_PRODUCT_ID) return [];
  const variants = product.variants ?? [{id: product.variantId, title: product.variantTitle, price: product.price, available: product.available}];
  return DIRECT_IDS.flatMap(id => {
    const variant = variants.find(v => v.id === id && v.available && Number.isFinite(v.price) && v.price > 0);
    return variant ? [{...product, variantId: id, variantTitle: variant.title, price: variant.price,
      available: true, websiteOnly: true, fixedWeekly: false,
      description: '廠商直寄｜台灣本島宅配免運，不提供超商取貨。',
    }] : [];
  });
}

export const CATSHOME_HQ_PRODUCT_ID = '3dfdef78-57e2-4753-9fb4-645393800c2d';
const APPROVED_PRICES: Record<string, number> = {'68622234321273': 599, '68622234354041': 999};

/** Phase 1 is test-only. Never enable on an OA deployment or shared/production database. */
export function catshomeNativeCartTestEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.CI !== 'true' || env.NODE_ENV !== 'test' || env.CATSHOME_NATIVE_CART_TEST_MODE !== 'true'
      || env.RAILWAY_ENVIRONMENT_NAME || env.VERCEL_ENV) return false;
  try {
    const url = new URL(env.DATABASE_URL ?? '');
    return ['postgres:', 'postgresql:'].includes(url.protocol)
      && ['localhost', '127.0.0.1'].includes(url.hostname)
      && url.pathname === '/ci' && url.username === 'ci';
  } catch { return false; }
}

/** Only configured, uniquely mapped, in-stock exact variants at the agreed price. */
export function catshomeNativeCartProducts(product: LineShopProduct, ready: ReadonlySet<string>,
    env: Record<string, string | undefined> = process.env): LineShopProduct[] {
  return vendorDirectWebsiteProducts(product).map(item => {
    const native = catshomeNativeCartTestEnabled(env) && ready.has(item.variantId)
      && item.price === APPROVED_PRICES[item.variantId];
    return { ...item, websiteOnly: !native, nativeLineCart: native, imageUrl: CATSHOME_APPROVED_IMAGE };
  });
}
export function hasCatshomeNativeCartAction(product: LineShopProduct): boolean {
  return product.id === CATSHOME_PRODUCT_ID && isVendorDirectVariantId(product.variantId)
    && product.nativeLineCart === true && !product.websiteOnly && product.available
    && product.price === APPROVED_PRICES[product.variantId];
}
