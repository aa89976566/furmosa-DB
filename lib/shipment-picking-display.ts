/** Quantity is the count of sellable units, never the item's weight.
 * Only an explicit per-pack weight and two-piece specification in the saved
 * shipment snapshot can override a legacy weight unit. No catalog lookups. */
export function shipmentPickingUnit(item: {
  productName: string;
  weightGrams?: number | null;
  unit?: string | null;
  notes?: string | null;
}): string | null {
  const unit = item.unit?.trim() || null;
  if (unit && !/^(?:g|kg|克|公克|公斤)$/i.test(unit)) return unit;
  if (item.weightGrams && /(?:雙片裝|兩片裝|2片裝)/.test(item.productName)) {
    const packWeight = item.notes?.match(/(?:^|[^\d])(\d+)\s*g\s*[/／]\s*包/i);
    const twoPieces = /(?:^|[^\d])2\s*片(?:[，,；;。\s]|$)/.test(item.notes ?? '');
    if (packWeight && Number(packWeight[1]) === item.weightGrams && twoPieces) return '包';
  }
  return null;
}

/** Do not name a mixed or unknown count as pieces, bags or grams. */
export function shipmentPickingTotal(items: readonly { quantity: number; pickingUnit?: string | null }[]): string {
  const total = items.reduce((sum, item) => sum + item.quantity, 0);
  const unit = items[0]?.pickingUnit;
  return unit && items.every(item => item.pickingUnit === unit)
    ? `共 ${total} ${unit}`
    : `總數量 ${total}`;
}
