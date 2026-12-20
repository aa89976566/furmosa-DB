import type { PaymentOrder, Prisma } from '@prisma/client';
import { isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';
import { prisma } from '@/lib/prisma';
import { isUnresolvedRefillPayment } from '@/lib/refill/payment-state';

export const REFILL_QUERY_INTERVAL_MS = 10 * 60_000;

type Attempt = Pick<PaymentOrder,
  'id' | 'provider' | 'purpose' | 'merchantTradeNo' | 'amount' | 'status' |
  'createdAt' | 'updatedAt' | 'callbackPayload'
>;

// Customer reads and the Preview worker compete for the same timestamp.
// Only its owner may query the original trade. Never hold a lock over HTTP.
export async function claimAndReconcileRefillPayment(input: {
  orderId: string;
  customerId: string;
  orderStatus: string;
  attempt: Attempt;
  now: Date;
  scope?: Prisma.PaymentOrderWhereInput;
}) {
  const { orderId, customerId, orderStatus, attempt, now, scope } = input;
  const due = now.getTime() - REFILL_QUERY_INTERVAL_MS;
  if (attempt.provider !== 'ecpay' || !isUnresolvedRefillPayment(attempt) ||
      attempt.createdAt.getTime() > due || attempt.updatedAt.getTime() > due ||
      !isEcpayCheckoutAllowed() || !isEcpayConfigured()) return null;

  const claimed = await prisma.paymentOrder.updateMany({
    where: {
      id: attempt.id, refillOrderId: orderId, merchantTradeNo: attempt.merchantTradeNo,
      amount: attempt.amount, status: attempt.status, updatedAt: attempt.updatedAt,
      provider: 'ecpay', purpose: attempt.purpose,
      refillOrder: { customerId, status: orderStatus },
      ...(scope && { AND: scope }),
    },
    data: { updatedAt: now },
  });
  if (claimed.count !== 1) return null;
  const { reconcileRefillTrade } = await import('@/lib/refill/callback');
  return reconcileRefillTrade({
    merchantTradeNo: attempt.merchantTradeNo, amount: attempt.amount, orderId,
  });
}
