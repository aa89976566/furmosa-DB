import type { Prisma, PrismaClient } from '@prisma/client';
import { lineKey, progress, stage } from '../orders/purchase-progress';
import { operationalOrderWhere } from '../orders/test-visibility';
import { supplyMode } from './supply';

export const entityType = 'hq_purchase_progress';
export const eligible: Prisma.OrderWhereInput = {
  ...operationalOrderWhere, archivedAt: null, deletedAt: null,
  externalStore: { not: null }, externalOrderId: { not: null },
  status: { notIn: ['cancelled', 'completed', 'shipped'] },
  paymentStatus: 'paid', omsStatus: 'FULFILLMENT_PENDING',
};
export const pending: Prisma.ShipmentItemWhereInput = {
  shipment: { status: 'pending', order: { is: eligible } },
};
export const newest = [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.StatusAuditLogOrderByWithRelationInput[];

/** Count each order once per product, even across variants and split shipments. */
export async function loadSupplyPriority(
  db: Pick<PrismaClient, 'shipmentItem' | 'statusAuditLog'>,
): Promise<Map<string, number>> {
  const items = await db.shipmentItem.findMany({
    where: { ...pending, product: { status: 'active', productCategory: 'STANDARD' } },
    select: {
      id: true, productId: true, variantKey: true, quantity: true,
      shipment: { select: { orderId: true } },
      product: { select: { sku: true, notes: true } },
    },
  });
  if (!items.length) return new Map();
  const keys = items.map(lineKey);
  const logs = await db.statusAuditLog.findMany({
    where: { entityType, entityId: { in: keys } }, orderBy: newest,
    select: { entityId: true, newStatus: true },
  });
  const latest = new Map<string, string>();
  for (const log of logs) {
    if (!latest.has(log.entityId)) latest.set(log.entityId, log.newStatus);
  }
  const orders = new Map<string, Set<string>>();
  for (const [index, item] of items.entries()) {
    const { orderId } = item.shipment;
    if (!orderId) continue;
    const mode = supplyMode(item.product.sku, item.product.notes);
    if (progress(mode, stage(latest.get(keys[index]))).closed) continue;
    const ids = orders.get(item.productId) ?? new Set<string>();
    ids.add(orderId);
    orders.set(item.productId, ids);
  }
  return new Map(Array.from(orders, ([id, ids]) => [id, ids.size] as const));
}
