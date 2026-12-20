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

// A later success on another attempt can reclassify this one as a duplicate.
// Keep it in the month it was first observed by the same shop on this order.
export function paymentReviewDate(
  attempt: { status: string; createdAt: Date; paidAt: Date | null }, firstEvidence?: Date,
) {
  const duplicateAt = attempt.status === 'duplicate_paid' ? attempt.paidAt : null;
  if (duplicateAt && (!firstEvidence || duplicateAt < firstEvidence)) return duplicateAt;
  return firstEvidence ?? attempt.createdAt;
}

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

// Closed orders do not hold stock. Only verified evidence of an unresolved
// payment can bring them back into the list for review, never for checkout.
export const CLOSED_PREORDER_STATUSES = ['cancelled', 'expired'];

// A stale tab may have a different checkout key, or even a pre-existing draft.
// Reuse the disputed original only for the same buyer, shop, flavour and offer.
type Offer = { customerId: string; merchantId: string; requestedFlavourId: string | null; orderType: string };

export async function offersUnderReview(
  db: Pick<Prisma.TransactionClient, 'refillOrder'>,
  offers: Offer[],
) {
  const candidates = offers.filter(order => order.requestedFlavourId);
  if (!candidates.length) return [];
  const rows = await db.refillOrder.findMany({
    where: {
      OR: candidates.map(({ customerId, merchantId, requestedFlavourId, orderType }) => ({
        customerId, merchantId, requestedFlavourId, orderType,
        auditLogs: { some: { ...gatewayReviewWhere, merchantId } },
      })),
      status: { in: ['payment_failed', ...CLOSED_PREORDER_STATUSES] },
    },
    include: orderReviewSelection, orderBy: { createdAt: 'desc' },
  });
  return rows.filter(hasPaymentReview);
}

export async function failedPreorderUnderReview(
  db: Pick<Prisma.TransactionClient, 'refillOrder'>, order: Offer,
) {
  const [match] = await offersUnderReview(db, [order]);
  if (!match) return null;
  const { auditLogs: _evidence, ...original } = match;
  return original;
}
