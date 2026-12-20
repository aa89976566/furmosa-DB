import type { Prisma } from '@prisma/client';

export const TIMEOUT_REVIEW = 'ecpay_query_timeout_requires_review';
export const GATEWAY_REVIEW_ACTIONS = [
  'ecpay_order_requires_review',
  'ecpay_closed_payment_requires_review',
  'ecpay_duplicate_payment_requires_refund',
];

export const gatewayReviewWhere = {
  actorType: 'ecpay', success: false, action: { in: GATEWAY_REVIEW_ACTIONS },
} satisfies Prisma.RefillAuditLogWhereInput;

// Project only the evidence needed to determine whether another charge is safe.
// No provider payload, audit detail or card metadata goes into a customer response.
export const orderReviewSelection = {
  auditLogs: {
    where: {
      OR: [gatewayReviewWhere, { actorType: 'system', success: false, action: TIMEOUT_REVIEW }],
      paymentOrder: { provider: 'ecpay', purpose: { in: ['refill', 'extra_topup'] }, status: { not: 'paid' } },
    },
    select: {
      action: true, merchantId: true,
      paymentOrder: { select: { refillOrderId: true, status: true } },
    },
  },
} satisfies Prisma.RefillOrderSelect;

export type OrderReviewEvidence = Partial<Prisma.RefillOrderGetPayload<{ select: typeof orderReviewSelection }>>;

export function hasPaymentReview(order: OrderReviewEvidence & { id: string; merchantId: string }) {
  return order.auditLogs?.some(log => {
    const payment = log.paymentOrder;
    if (!payment || payment.refillOrderId !== order.id || payment.status === 'paid') return false;
    if (log.action === TIMEOUT_REVIEW) {
      return payment.status === 'pending' && (!log.merchantId || log.merchantId === order.merchantId);
    }
    return log.merchantId === order.merchantId && GATEWAY_REVIEW_ACTIONS.includes(log.action);
  }) ?? false;
}

// A stale tab may have a different checkout key, or even a pre-existing draft.
// Reuse the disputed original only for the same buyer, shop, flavour and offer.
export async function failedPreorderUnderReview(
  db: Pick<Prisma.TransactionClient, 'refillOrder'>,
  order: { customerId: string; merchantId: string; requestedFlavourId: string | null; orderType: string },
) {
  if (!order.requestedFlavourId) return null;
  const rows = await db.refillOrder.findMany({
    where: {
      customerId: order.customerId, merchantId: order.merchantId,
      requestedFlavourId: order.requestedFlavourId, orderType: order.orderType, status: 'payment_failed',
      auditLogs: { some: { ...gatewayReviewWhere, merchantId: order.merchantId } },
    },
    include: orderReviewSelection, orderBy: { createdAt: 'desc' },
  });
  const match = rows.find(hasPaymentReview);
  if (!match) return null;
  const { auditLogs: _evidence, ...original } = match;
  return original;
}
