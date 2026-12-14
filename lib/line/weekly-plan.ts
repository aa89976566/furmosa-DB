// Internal planning only. Inputs must come from verified server-side records.
// Prices are integer hundredths of TWD. No checkout or publishing authority.
export type OfferInput = {
  productId: string; variantId: string; category: string;
  price: number; cost: number | null; floor: number | null;
  stock: number; netSales: number; active: boolean;
  costVerified: boolean; hqMatches: number; termsVerified: boolean;
  blocked: boolean; fivePack: boolean; floorRequired: boolean;
};

const week = 7 * 86400000;
const positive = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

export function planWeeklyOffers(
  inputs: readonly OfferInput[], previous: readonly string[] | null,
  startsAt: number, now: number,
) {
  // Monday 09:00 Taipei is Monday 01:00 UTC.
  if (!Number.isSafeInteger(startsAt) || new Date(startsAt).getUTCDay() !== 1 ||
      startsAt % 86400000 !== 3600000 || !Number.isSafeInteger(now) ||
      now < startsAt || now >= startsAt + week) return null;
  const counts = new Map<string, number>();
  for (const row of inputs) counts.set(row.variantId, (counts.get(row.variantId) ?? 0) + 1);
  const eligible = inputs.flatMap(row => {
    if (!/^\d+$/.test(row.productId) || !/^\d+$/.test(row.variantId) ||
        counts.get(row.variantId) !== 1 || !row.category?.trim() ||
        row.active !== true || row.hqMatches !== 1 || row.costVerified !== true ||
        row.termsVerified !== true || row.blocked !== false || row.fivePack !== false ||
        !positive(row.stock) || !positive(row.price) || !positive(row.cost) ||
        !Number.isSafeInteger(row.price * 9) || !Number.isSafeInteger(row.netSales) ||
        (row.floorRequired !== false && !positive(row.floor)) ||
        (row.floor !== null && !positive(row.floor))) return [];
    const sale = Math.floor(row.price * 9 / 10);
    if (sale < (row.floor ?? 0) || sale - row.cost < 3000) return [];
    return [{ ...row, sale }];
  }).sort((a,b) => a.netSales - b.netSales || b.stock - a.stock ||
    a.productId.localeCompare(b.productId) || a.variantId.localeCompare(b.variantId));
  const products = new Set(previous ?? []);
  const categories = new Set<string>();
  const picks: { productId: string; variantId: string; price: number; sale: number }[] = [];
  if (previous !== null) {
    for (const diverse of [true,false]) {
      for (const row of eligible) {
        if (picks.length === 4) break;
        if (products.has(row.productId) || (diverse && categories.has(row.category))) continue;
        products.add(row.productId);
        categories.add(row.category);
        const { productId, variantId, price, sale } = row;
        picks.push({ productId, variantId, price, sale });
      }
    }
  }
  return { startsAt, endsAt: startsAt + week, status: 'draft' as const,
    missingHistory: previous === null, eligibleVariantIds: eligible.map(x => x.variantId), picks };
}
