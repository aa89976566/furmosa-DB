/** 揀貨顯示而非庫存單位轉換。SKU 與訂單快照口味、雙片限量規格必須一致。 */
const LIMITED_FLAVORS: Readonly<Record<string, string>> = {
  'FUR-0562': '雞肉原味',
  'FUR-0563': '牛肉紫薯',
  'FUR-0564': '羊肉蘋果',
};

export type PickingItem = {
  sku?: string | null;
  productName: string;
  quantity: number;
  weightGrams?: number | null;
  unit?: string | null;
  variantLabel?: string | null;
  contentsLabel?: string | null;
};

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
  return `${item.quantity}${item.unit ? ' ' + item.unit : ''}`;
}

export function limitedPickingTotal(items: PickingItem[]) {
  const packs = items.map(limitedDoublePack);
  if (packs.length === 0 || packs.some((item) => item === null)) return null;
  return packs.reduce<{ packs: number; pieces: number }>((total, item) => ({
    packs: total.packs + (item?.packs ?? 0), pieces: total.pieces + (item?.pieces ?? 0),
  }), { packs: 0, pieces: 0 });
}
