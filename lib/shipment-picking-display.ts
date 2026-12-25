type PickingSourceLine = { sku: string; quantity: number | null };

/** Quantity counts the sellable units, never grams. An ambiguous legacy weight
 * unit is corrected only if the saved pack spec and a unique order line agree.
 * Partial/duplicate/unmatched source lines stay unknown instead of guessing. */
export function shipmentPickingUnit(item: {
  productName: string;
  sku?: string | null;
  quantity?: number;
  weightGrams?: number | null;
  unit?: string | null;
  notes?: string | null;
}, sourceLines: readonly PickingSourceLine[] = []): string | null {
  const unit = item.unit?.trim() || null;
  if (unit && !/^(?:g|kg|克|公克|公斤)$/i.test(unit)) return unit;
  const matching = sourceLines.filter(line => !!item.sku && line.sku === item.sku);
  if (matching.length !== 1 || typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity)
      || (item.quantity ?? 0) <= 0 || matching[0]?.quantity !== item.quantity) return null;
  if (item.weightGrams && /(?:雙片裝|兩片裝|2片裝)/.test(item.productName)) {
    const packWeight = item.notes?.match(/(?:^|[^\d])(\d+)\s*g\s*[/／]\s*包/i);
    const twoPieces = /(?:^|[^\d])2\s*片(?:[，,；;。\s]|$)/.test(item.notes ?? '');
    if (packWeight && Number(packWeight[1]) === item.weightGrams && twoPieces) return '包';
  }
  return null;
}

/** Never add quantities with differing units or pretend an unknown unit is a piece. */
export function shipmentPickingTotal(items: readonly { quantity: number; pickingUnit?: string | null }[]): string {
  const totals = new Map<string, number>();
  let unknown = 0;
  for (const item of items) {
    if (!item.pickingUnit) { unknown++; continue; }
    totals.set(item.pickingUnit, (totals.get(item.pickingUnit) ?? 0) + item.quantity);
  }
  const labels = Array.from(totals, ([unit, quantity]) => `${quantity} ${unit}`);
  if (unknown) labels.push(`${unknown} 項單位待確認`);
  return labels.length ? `共 ${labels.join('、')}` : '尚無品項';
}
