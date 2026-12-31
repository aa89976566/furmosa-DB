import type { Prisma } from '@prisma/client';
import { catshomeDirectReviewIssue } from '../orders/catshome-direct';

/** Serialize old write paths against intake, then re-read. Prevents a check/write race during enrollment. */
export async function guardLegacyOrderTx(tx: Prisma.TransactionClient, orderId: string) {
  const order = await tx.order.findUnique({ where: { id: orderId },
    select: { externalStore: true, externalOrderId: true } });
  if (!order) throw new Error('訂單不存在');
  if (order.externalStore && order.externalOrderId) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`shopify:${order.externalStore}:${order.externalOrderId}`}, 0))`;
  }
  const fresh = await tx.order.findUnique({ where: { id: orderId }, select: {
    omsStatus: true, source: true, externalStore: true, externalOrderId: true,
    shopifySnapshot: true, items: { select: { productId: true } },
  } });
  if (!fresh || fresh.omsStatus) throw new Error('OMS 訂單不可使用舊的修改或出貨操作，請先完成專用審核');
  // Legacy imports may have no OMS status; a mapped direct product may also
  // exist in a manual order. Never use the whole-order edit/shipment path.
  const shopifySource = fresh.source === 'shopify' || (fresh.externalStore && fresh.externalOrderId);
  const directIssue = catshomeDirectReviewIssue(shopifySource ? fresh.shopifySnapshot : null, fresh.items);
  if (directIssue) throw new Error(directIssue.message);
}

