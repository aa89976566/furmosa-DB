import { createHash } from 'node:crypto';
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
  const excluded: { variantId: string; reasons: string[] }[] = [];
  const eligible = inputs.flatMap(row => {
    const reasons: string[] = [];
    if (!/^\d+$/.test(row.productId) || !/^\d+$/.test(row.variantId) || !row.category?.trim()) reasons.push('商品識別缺漏');
    if (counts.get(row.variantId) !== 1) reasons.push('規格重複');
    if (row.active !== true || !positive(row.stock)) reasons.push('未上架或無庫存');
    if (row.hqMatches !== 1) reasons.push('HQ 對應不唯一');
    if (row.costVerified !== true || !positive(row.cost)) reasons.push('成本未核');
    if (row.termsVerified !== true || row.blocked !== false) reasons.push('交易條件或活動待核');
    if (row.fivePack !== false) reasons.push('五包九折範圍未排除');
    if (!positive(row.price) || !Number.isSafeInteger(row.price * 9) ||
        !Number.isSafeInteger(row.netSales)) reasons.push('售價或銷量資料異常');
    if ((row.floorRequired !== false || row.floor !== null) && !positive(row.floor)) reasons.push('品牌底價未核');
    const sale = Math.floor(row.price * 9 / 10);
    if (sale < (row.floor ?? 0)) reasons.push('低於品牌底價');
    if (positive(row.cost) && sale - row.cost < 3000) reasons.push('折後價差不足');
    if (reasons.length) {
      excluded.push({ variantId: row.variantId, reasons });
      return [];
    }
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
  // Bind the revision to the customer-facing selection, never to private costs.
  const revision = createHash('sha256')
    .update(JSON.stringify(['weekly-v1', startsAt, startsAt + week, picks])).digest('hex');
  const resting = eligible.filter(row => previous?.includes(row.productId)).map(row => row.variantId);
  return { revision, excluded, resting, startsAt, endsAt: startsAt + week, status: 'draft' as const,
    missingHistory: previous === null, eligibleVariantIds: eligible.map(x => x.variantId), picks };
}
