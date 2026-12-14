import type { WeeklySnapshot } from '../weekly-native';
import { auditWeeklyCampaign } from '../weekly-public';

export const start = Date.UTC(2026, 11, 14, 1);
export const week = 604800000;
export const photo = 'https://cdn.shopify.com/s/files/1/a.jpg?v=42';
export function approved(price = 125, startsAt = start): WeeklySnapshot {
  const endsAt = startsAt + week;
  const ids = { productId: '5', variantId: '51' };
  const pack = { unit: '件', unitQty: 1, weightGrams: null, cost: 50, variantId: '51' };
  const source: WeeklySnapshot[0] = {
    currency: 'TWD', variants: [{
      legacyResourceId: '51', title: '1 包', price: String(price), availableForSale: true, inventoryQuantity: 3,
      product: { legacyResourceId: '5', title: '模擬商品', vendor: 'mock', productType: 'care',
        status: 'ACTIVE', onlineStoreUrl: 'https://furmosa.com/products/test' },
      barcodes: { nodes: [] },
      inventoryItem: { tracked: true, unitCost: { amount: '50', currencyCode: 'TWD' } },
    }],
    tiers: [{ ...pack, status: 'active', productStatus: 'active', price, policy: 'variant', pooled: false }],
    terms: [{ ...pack, reference: 'internal-only', productId: '5', productTitle: '模擬商品',
      variantTitle: '1 包', currency: 'TWD', validFrom: startsAt, validUntil: endsAt,
      floorRequired: false, floor: null, barcode: null, stockVerified: true, packCostVerified: true,
      discountApproved: true, poolVerified: false, expenses: null }],
    campaigns: { startsAt, checked: true, fivePackProducts: [], excludedProducts: [], excludedVariants: [] },
    sales: [], salesComplete: true, previous: { startsAt: startsAt - week, productIds: [] },
  };
  const revision = auditWeeklyCampaign(source, [], startsAt, startsAt)!.revision;
  return [source, [], { status: 'approved', revision, startsAt, endsAt, discountId: 'demo' },
    { id: 'demo', startsAt, endsAt, currency: 'TWD', status: 'active',
      prices: [{ ...ids, price: price * 100, sale: price * 90 }] },
    [{ ...ids, imageUrl: photo + '&private=hidden' }]];
}
