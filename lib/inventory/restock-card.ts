import type { PurchaseRule } from './purchase-rule';
import { outstandingPurchaseLines, type PendingPurchase } from './dashboard-procurement';
import { isMadeToOrderHqProduct } from './shipment-advisory';
import { inventoryUnit, type InventoryRow } from './workbench';

export type SupplyInfo = {
  incoming: number | null;
  isLine: boolean;
  url: string | null;
  purchasable: boolean;
  rule?: PurchaseRule | null;
};

export function mainIncoming(orders: PendingPurchase[]) {
  const amounts = new Map<string, Map<string, number>>();
  for (const order of orders) {
    if (order.warehouse.code !== 'WH-MAIN') continue;
    for (const line of outstandingPurchaseLines(order)) {
      const units = amounts.get(line.productId) ?? new Map<string, number>();
      const unit = inventoryUnit(line.unit) ?? '?';
      units.set(unit, (units.get(unit) ?? 0) + line.remaining);
      amounts.set(line.productId, units);
    }
  }
  return (id: string, unit: string | null) => {
    const units = amounts.get(id);
    if (!unit || (units && (units.size !== 1 || !units.has(unit)))) return null;
    return units?.get(unit) ?? 0;
  };
}

export function restockGap(row: InventoryRow, incoming: number | null) {
  if (row.supplyMode && row.supplyMode !== 'stock') return null;
  if (!row.canCount || !row.lastCountedAt || row.quantity === null || row.quantity < 0 ||
      row.reorderPoint == null || incoming === null || isMadeToOrderHqProduct(row.hqSku)) return null;
  return Math.max(0, row.reorderPoint - row.quantity - incoming);
}

export function linePeers(row: InventoryRow, rows: InventoryRow[], supply: Record<string, SupplyInfo>) {
  if (!row.vendorId || !supply[row.id]?.isLine || supply[row.id]?.rule || (row.supplyMode && row.supplyMode !== 'stock')) return [];
  return rows.filter(other => other.id !== row.id && other.vendorId === row.vendorId &&
    supply[other.id]?.isLine && !supply[other.id]?.rule && (restockGap(other, supply[other.id].incoming) ?? 0) > 0);
}
