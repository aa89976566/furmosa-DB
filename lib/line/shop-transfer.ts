import type { Order, LineShopPayment, Prisma } from '@prisma/client';
import type { LineShopDraft } from './chat-session';

type TransferOrder = Pick<Order, 'id' | 'source' | 'externalStore' | 'externalOrderId' | 'orderNumber'
  | 'paymentStatus' | 'status' | 'archivedAt' | 'deletedAt' | 'paidAt' | 'total' | 'note' | 'customerId'> & {
  customer: { lineUserId: string | null } | null;
  lineShopPayment: Pick<LineShopPayment, 'status' | 'lineUserId' | 'amount'> | null;
};

export type TransferRef = { orderId: string; orderNumber: string; checkoutKey?: string; amount: number };
export type ShopDraft = LineShopDraft & { previousTransfer?: TransferRef };

export function shopPaymentState(
  order: TransferOrder | null, lineUserId: string, ref?: TransferRef,
) {
  if (!order || order.source !== 'line' || order.externalStore !== 'line-chat' ||
      (ref && (ref.orderId !== order.id || ref.orderNumber !== order.orderNumber))) return 'unavailable';
  const payment = order.lineShopPayment;
  // A number supplied in chat alone cannot identify the owner. For legacy transfers
  // only accept a matching server-side checkout key from this user's saved session.
  if (payment ? payment.lineUserId !== lineUserId
    : !ref?.checkoutKey || ref.checkoutKey !== order.externalOrderId ||
      (order.customerId && order.customer?.lineUserId !== lineUserId)) return 'unavailable';
  if (order.deletedAt || order.archivedAt || order.status === 'cancelled') return 'unavailable';
  if (order.paymentStatus === 'paid') return 'paid';
  if (order.paymentStatus !== 'unpaid' || order.paidAt || order.total !== (payment?.amount ?? ref?.amount) ||
      !Number.isSafeInteger(order.total) || order.total < 1) return 'unavailable';
  if (payment && payment.status !== 'transfer') {
    return payment.status === 'ready' || payment.status === 'card_open' ? 'card' : 'unavailable';
  }
  return /(?:^|\n)轉帳末五碼：\d{5}(?:\n|$)/.test(order.note ?? '') ? 'reported' : 'transfer';
}

export async function reportShopTransfer(
  db: Pick<Prisma.TransactionClient, 'order'>, order: TransferOrder,
  lineUserId: string, ref: TransferRef | undefined, digits: string,
) {
  if (!/^\d{5}$/.test(digits) || shopPaymentState(order, lineUserId, ref) !== 'transfer') return false;
  // Compare-and-set protects both concurrent reports and HQ edits between read and write.
  const result = await db.order.updateMany({
    where: {
      id: order.id, source: 'line', externalStore: 'line-chat', externalOrderId: order.externalOrderId,
      orderNumber: order.orderNumber, paymentStatus: 'unpaid', paidAt: null, status: { not: 'cancelled' },
      archivedAt: null, deletedAt: null, total: order.total, note: order.note,
      lineShopPayment: order.lineShopPayment ? { lineUserId, status: 'transfer', amount: order.total } : null,
      ...(!order.lineShopPayment && {
        customerId: order.customerId, ...(order.customerId && { customer: { lineUserId } }),
      }),
    },
    data: { note: `${order.note ?? ''}\n轉帳末五碼：${digits}\n顧客已回報，待人工核帳` },
  });
  return result.count === 1;
}
