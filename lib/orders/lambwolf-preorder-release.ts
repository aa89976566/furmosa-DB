import type { Prisma } from '@prisma/client';
import { guardLegacyOrderTx } from '@/lib/shopify/legacy-gate';
import { isLambwolfPreorderSku, planLineShopPreorderRelease } from './line-shop-handoff';

/** Internal HQ release, called only after HQ authentication; not a payment endpoint.
 * ECPay's verified callback records paid/paidAt but may leave a LINE order draft.
 * Accept that paid draft without altering payment records or issuing another receipt.
 */
export async function releaseLambwolfPreorderShipmentTx(
  tx: Prisma.TransactionClient, orderId: string, actor: { userId: string; name: string | null },
  nextShipmentNumber: () => Promise<string>,
) {
  await guardLegacyOrderTx(tx, orderId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
  const order = await tx.order.findUnique({
    where: { id: orderId }, include: {
      customer: { select: { name: true, phone: true } },
      items: { select: { productId: true, productName: true, sku: true, quantity: true, weightGrams: true, variantKey: true, unit: true } },
      shipments: { select: { status: true } },
    },
  });
  if (!order || order.deletedAt || order.archivedAt || order.omsStatus || order.source !== 'line'
      || order.externalStore !== 'line-chat' || order.paymentStatus !== 'paid' || !order.paidAt
      || !['draft','confirmed'].includes(order.status) || order.fulfillmentStatus !== 'pending'
      || !order.items.some(item => isLambwolfPreorderSku(item.sku))) {
    throw new Error('不是已核帳且待到貨的 LINE Lambwolf 預購訂單');
  }
  if (order.shipments.some(shipment => shipment.status !== 'cancelled')) return { kind: 'already_released' as const };
  const stock = await tx.$queryRaw<Array<{ready: boolean}>>`SELECT hq_lw_assert_order_stock(${orderId}, true) AS ready`;
  if (stock[0]?.ready !== true) throw new Error('尚未核實進貨或規格，維持待到貨');
  const plan = planLineShopPreorderRelease(order);
  if (!plan.shipment) throw new Error('無法建立整筆預購出貨單');
  const { items, ...shipment } = plan.shipment;
  const created = await tx.shipment.create({ data: { ...shipment, shipmentNumber: await nextShipmentNumber(), orderId, items: { create: items } } });
  // Confirm the paid card draft only after receipt; leave paidAt and payment status untouched.
  if (order.status === 'draft') await tx.order.update({ where: { id: orderId }, data: { status: 'confirmed' } });
  await tx.statusAuditLog.create({ data: { entityType: 'order', entityId: orderId,
    previousStatus: order.status, newStatus: 'confirmed', actorType: 'user', actorId: actor.userId,
    metadataJson: JSON.stringify({ action: 'lambwolf_verified_receipt_release', reviewerName: actor.name, shipmentId: created.id }) } });
  return { kind: 'created' as const, shipmentId: created.id };
}
