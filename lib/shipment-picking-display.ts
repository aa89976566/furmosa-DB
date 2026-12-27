/** 揀貨顯示而非庫存單位轉換。SKU 與訂單快照口味、雙片限量規格必須一致。 */
const LIMITED_FLAVORS: Readonly<Record<string, string>> = {
  'FUR-0562': '雞肉原味',
  'FUR-0563': '牛肉紫薯',
  'FUR-0564': '羊肉蘋果',
};

export type GiftPacking = {
  label: string;
  confirmedGift: boolean;
  needsReview: boolean;
};

export type PickingItem = {
  sku?: string | null;
  productName: string;
  quantity: number;
  weightGrams?: number | null;
  unit?: string | null;
  variantLabel?: string | null;
  contentsLabel?: string | null;
  giftPacking?: GiftPacking | null;
};

// 出貨明細沒有 isGift，必須用同張訂單的快照核對，不能只靠 SKU 或售價。
export const pickingOrderItemSelect = {
  productId: true, sku: true, variantKey: true, quantity: true, weightGrams: true, unit: true, isGift: true,
} as const;

type PackingLine = {
  productId: string;
  sku: string;
  variantKey: string | null;
  quantity: number;
  weightGrams: number | null;
  unit: string | null;
};

const gramUnit = (unit: string | null) => /^(g|克|公克)$/i.test(unit?.trim() ?? '');

export function shipmentGiftPacking(
  item: PackingLine,
  orderItems?: readonly (PackingLine & { isGift: boolean })[],
): GiftPacking | null {
  if (!gramUnit(item.unit) || !orderItems?.length) return null;
  const matches = orderItems.filter(line =>
    line.productId === item.productId && line.sku === item.sku && line.variantKey === item.variantKey &&
    line.quantity === item.quantity && line.weightGrams === item.weightGrams && gramUnit(line.unit));
  if (!matches.some(line => line.isGift)) return null;
  // 同規格付費商品和贈品若無法分辨，可顯示相同重量，但不能逐列猜贈品身分。
  const confirmedGift = matches.every(line => line.isGift);
  const review = (label: string): GiftPacking => ({ label, confirmedGift, needsReview: true });
  const grams = item.weightGrams;
  if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) return review('數量待核對');
  // 舊散裝單的 quantity 可能直接記錄克數，未綁規格時不可換算成多包。
  if (!item.variantKey && item.quantity > 1) return review(`原單 ${item.quantity} 克 · 包數待核對`);
  if (grams == null || !Number.isSafeInteger(grams) || grams <= 0) return review('重量待核對');
  // 人工贈品以實際分裝重量為準，不由商品主檔反推。
  return { label: `${grams}g × ${item.quantity} 包`, confirmedGift, needsReview: false };
}

export function limitedDoublePack(item: PickingItem) {
  const flavor = item.sku ? LIMITED_FLAVORS[item.sku] : undefined;
  if (!flavor || !item.productName.includes(flavor) ||
      !/(雙片裝|兩片裝)/.test(item.productName) || !item.productName.includes('限量') ||
      !Number.isInteger(item.quantity) || item.quantity <= 0) return null;
  const weight = item.weightGrams;
  // 當快照重量存在且非 50g，不推定規格。
  if (weight != null && weight !== 50) return null;
  return { packs: item.quantity, pieces: item.quantity * 2 };
}

export function pickingQuantity(item: PickingItem): string {
  const limited = limitedDoublePack(item);
  if (limited) return `${limited.packs} 包`;
  if (item.giftPacking) return item.giftPacking.label;
  return `${item.quantity}${item.unit ? ' ' + item.unit : ''}`;
}

export function limitedPickingTotal(items: PickingItem[]) {
  const packs = items.map(limitedDoublePack);
  if (packs.length === 0 || packs.some((item) => item === null)) return null;
  return packs.reduce<{ packs: number; pieces: number }>((total, item) => ({
    packs: total.packs + (item?.packs ?? 0), pieces: total.pieces + (item?.pieces ?? 0),
  }), { packs: 0, pieces: 0 });
}
