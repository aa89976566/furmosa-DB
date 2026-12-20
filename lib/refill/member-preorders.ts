import { prisma } from '@/lib/prisma';
import { formatRefillOrderStatus } from '@/lib/line/member-dashboard';
import { REFILL_ACTIVE_STATUSES } from './constants';
import { RefillError } from './errors';
import { hasPaymentReview, orderReviewSelection } from './payment-review';
import { refillPaymentState } from './payment-state';

const pageSize = 5;

// The cursor may have closed since page one. Verify ownership independently
// of the current status, then use a stable timestamp + id order for ties.
export async function memberPreorders(customerId: string, scope: 'open' | 'recent', after?: string) {
  let before: { createdAt: Date; id: string } | null = null;
  if (after !== undefined) {
    before = typeof after === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(after)
      ? await prisma.refillOrder.findUnique({ where: { id: after, customerId }, select: { createdAt: true, id: true } })
      : null;
    if (!before) throw new RefillError('請重新開啟預購紀錄。', 'ORDER_NOT_FOUND', 404);
  }

  const rows = await prisma.refillOrder.findMany({
    where: {
      customerId,
      ...(scope === 'open' ? { status: { in: [...REFILL_ACTIVE_STATUSES, 'payment_failed'] } } : {}),
      ...(before ? { OR: [
        { createdAt: { lt: before.createdAt } },
        { createdAt: before.createdAt, id: { lt: before.id } },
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
      payments: { select: { purpose: true, status: true, amount: true, callbackPayload: true } },
    },
  });
  const orders = rows.slice(0, pageSize).map(order => ({
    id: order.id, status: order.status, orderType: order.orderType, totalAmount: order.totalAmount,
    statusLabel: formatRefillOrderStatus(order.status, hasPaymentReview(order), refillPaymentState(order).paymentPending),
    createdAt: order.createdAt.toISOString(),
    flavourName: order.requestedFlavour?.name ?? null,
    storeName: order.merchant.name,
    ...(scope === 'open' ? { merchantId: order.merchantId, requestedFlavourId: order.requestedFlavourId } : {}),
  }));
  return { orders, more: rows.length > pageSize };
}

export type MemberPreorder = Awaited<ReturnType<typeof memberPreorders>>['orders'][number];
