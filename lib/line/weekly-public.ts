import { auditWeeklySources, type WeeklySources } from './weekly-sources';

// Server-side only. Read approval and effective discount from independent
// trusted records. These parameters must never come from a customer request.
export type WeeklyApproval = {
  status: 'approved' | 'revoked';
  revision: string;
  startsAt: number;
  endsAt: number;
  discountId: string;
};
type ActivePrice = {
  productId: string;
  variantId: string;
  price: number;
  sale: number;
};
export type WeeklyDiscount = {
  id: string;
  status: 'active' | 'inactive';
  currency: string;
  startsAt: number;
  endsAt: number;
  prices: readonly ActivePrice[];
};
export type WeeklyPhoto = { productId: string; variantId: string; imageUrl: string };

// The storefront collection can be narrower than the live five-pack rule.
// null means the rule scope could not be enumerated. [] means verified empty.
export function auditWeeklyCampaign(
  source: WeeklySources, fivePackRuleIds: readonly string[] | null,
  startsAt: number, now: number,
) {
  const c = source.campaigns;
  if (!c || !Array.isArray(fivePackRuleIds) || !Array.isArray(c.fivePackProducts)) return null;
  const fivePackProducts = [...new Set([...c.fivePackProducts, ...fivePackRuleIds])];
  return auditWeeklySources({ ...source, campaigns: { ...c, fivePackProducts } }, startsAt, now);
}

export function publicPhoto(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const valid = (url.hostname === 'cdn.shopify.com' && url.pathname.startsWith('/s/files/')) ||
      (url.hostname === 'furmosa.com' && url.pathname.startsWith('/cdn/shop/'));
    if (!valid || !/\.(?:png|webp|jpe?g|avif)$/i.test(url.pathname)) return null;
    // Do not forward arbitrary query parameters from an internal source.
    const version = url.searchParams.get('v');
    url.search = '';
    if (version && /^\d+$/.test(version)) url.searchParams.set('v', version);
    return url.href;
  } catch {
    return null;
  }
}

// Pure preview projection. null means hide the offer and render native empty
// state. Never substitute regular-price stock or expose the internal audit.
export function weeklyPublicFeed(
  source: WeeklySources, fivePackRuleIds: readonly string[] | null,
  approval: WeeklyApproval | null, discount: WeeklyDiscount | null,
  photos: readonly WeeklyPhoto[], now: number,
) {
  if (approval?.status !== 'approved' || discount?.status !== 'active' ||
      !approval.discountId?.trim() || discount.id !== approval.discountId ||
      discount.currency !== 'TWD' || !Array.isArray(discount.prices) ||
      !Array.isArray(photos) || !Number.isSafeInteger(discount.startsAt) ||
      !Number.isSafeInteger(discount.endsAt) || discount.startsAt > now ||
      discount.endsAt < approval.endsAt) return null;

  const plan = auditWeeklyCampaign(source, fivePackRuleIds, approval.startsAt, now);
  if (!plan || plan.missingHistory || plan.revision !== approval.revision ||
      plan.endsAt !== approval.endsAt || plan.picks.length === 0 || plan.picks.length > 4 ||
      discount.prices.length !== plan.picks.length) return null;

  const products = [];
  for (const pick of plan.picks) {
    const { productId, variantId, price, sale } = pick;
    const prices = discount.prices.filter(p => p.variantId === variantId);
    const images = photos.filter(p => p.variantId === variantId);
    if (prices.length !== 1 || prices[0].productId !== productId ||
        prices[0].price !== price || prices[0].sale !== sale ||
        images.length !== 1 || images[0].productId !== productId) return null;
    const imageUrl = publicPhoto(images[0].imageUrl);
    const item = source.variants.find(v => v.legacyResourceId === variantId &&
      v.product.legacyResourceId === productId);
    if (!imageUrl || !item?.product.title?.trim() || !item.title?.trim()) return null;

    products.push({
      productId, variantId, title: item.product.title.trim(),
      variantTitle: item.title === 'Default Title' ? '' : item.title.trim(),
      imageUrl, priceMinor: price, saleMinor: sale,
    });
  }
  return {
    version: 2 as const, revision: plan.revision, currency: 'TWD' as const,
    startsAt: plan.startsAt, endsAt: plan.endsAt, products,
  };
}
