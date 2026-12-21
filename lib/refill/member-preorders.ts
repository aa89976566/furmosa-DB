import { prisma } from '@/lib/prisma';
import { formatRefillOrderStatus } from '@/lib/line/member-dashboard';
import { REFILL_ACTIVE_STATUSES } from './constants';
import { RefillError } from './errors';
import { CLOSED_PREORDER_STATUSES, gatewayReviewWhere, hasPaymentReview, offersUnderReview, orderReviewSelection } from './payment-review';
import { refillPaymentState } from './payment-state';

const pageSize = 5;

// The cursor may have closed since page one. Verify ownership independently
// of the current status, then use a stable timestamp + id order for ties.
export async function memberPreorders(customerId: string, scope: 'open' | 'recent', after?: string, onlyId?: string) {
  let before: { createdAt: Date; id: string } | null = null;
  if (after !== undefined) {
    before = typeof after === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(after)
      ? await prisma.refillOrder.findUnique({ where: { id: after, customerId }, select: { createdAt: true, id: true } })
      : null;
    if (!before) throw new RefillError('請重新開啟預購紀錄。', 'ORDER_NOT_FOUND', 404);
  }

  const loadPage = (cursor: { createdAt: Date; id: string } | null) => prisma.refillOrder.findMany({
    where: {
      customerId,
      ...(onlyId !== undefined ? { id: onlyId } : {}),
      ...(scope === 'open' ? { AND: { OR: [
        { status: { in: [...REFILL_ACTIVE_STATUSES, 'payment_failed'] } },
        { status: { in: CLOSED_PREORDER_STATUSES }, auditLogs: { some: gatewayReviewWhere } },
      ] } } : {}),
      ...(cursor ? { OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { lt: cursor.id } },
      ] } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: pageSize + 1,
    select: {
      ...orderReviewSelection,
      id: true, createdAt: true, status: true, orderType: true, deliveryMode: true,
      baseAmount: true, extraAmount: true, totalAmount: true, paidAt: true,
      merchantId: true, requestedFlavourId: true,
      merchant: { select: { name: true } },
      requestedFlavour: { select: { name: true } },
      deliveredFlavour: { select: { id: true, name: true } },
      payments: { select: { purpose: true, status: true, amount: true, callbackPayload: true } },
    },
  });
  // Filter by the actual order and shop before counting rows for pagination.
  const rows: Awaited<ReturnType<typeof loadPage>> = [];
  while (rows.length <= pageSize) {
    const page = await loadPage(before);
    rows.push(...page.filter(row => scope === 'recent' ||
      !CLOSED_PREORDER_STATUSES.includes(row.status) || hasPaymentReview(row)));
    if (page.length <= pageSize) break;
    before = page[page.length - 1];
  }
  const visible = rows.slice(0, pageSize);
  const retryable = (row: typeof visible[number]) => row.status === 'draft' || row.status === 'payment_failed';
  const disputes = await offersUnderReview(prisma, visible.filter(retryable).map(row => ({ ...row, customerId })));
  const review = (row: typeof visible[number]) => hasPaymentReview(row) || (retryable(row) &&
    disputes.some(other => other.merchantId === row.merchantId &&
      other.requestedFlavourId === row.requestedFlavourId && other.orderType === row.orderType));
  const orders = visible.map(order => ({
    id: order.id, status: order.status, orderType: order.orderType, totalAmount: order.totalAmount,
    statusLabel: formatRefillOrderStatus(order.status, review(order), refillPaymentState(order).paymentPending),
    createdAt: order.createdAt.toISOString(),
    flavourName: order.requestedFlavour?.name ?? null,
    ...(order.status === 'completed' && order.requestedFlavourId && order.requestedFlavour?.name &&
        order.deliveredFlavour && order.deliveredFlavour.id !== order.requestedFlavourId &&
        order.deliveredFlavour.name !== order.requestedFlavour.name
      ? { deliveredFlavourName: order.deliveredFlavour.name } : {}),
    storeName: order.merchant.name,
    ...(scope === 'open' ? { merchantId: order.merchantId, requestedFlavourId: order.requestedFlavourId } : {}),
  }));
  return { orders, more: rows.length > pageSize };
}

export type MemberPreorder = Awaited<ReturnType<typeof memberPreorders>>['orders'][number];
