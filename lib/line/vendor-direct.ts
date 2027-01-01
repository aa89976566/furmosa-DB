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
