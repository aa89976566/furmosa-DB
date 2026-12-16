import { REFILL_PRICES } from '@/lib/refill/constants';

export type RefillPaymentSnapshot = {
  status: string;
  amount: number;
  purpose: string;
  callbackPayload?: unknown;
};

// https://developers.ecpay.com.tw/2878/
const FAILED_CODES = new Set([
  '0', '10100248', '10100251', '10100252', '10100254', '10100255', '10100256',
]);

export function isDefiniteRefillFailure(code: string) {
  return FAILED_CODES.has(code);
}

type Attempt = Pick<RefillPaymentSnapshot, 'status' | 'callbackPayload'>;

// Older versions classified every non-success code as a failure, even
// 10300066 or an unknown result. Apply the same rules as a live callback.
export function isUnresolvedRefillPayment(payment: Attempt) {
  const payload = payment.callbackPayload;
  return payment.status === 'pending' || (
    payment.status === 'failed' && payload != null && typeof payload === 'object' &&
    'RtnCode' in payload && !isDefiniteRefillFailure(String(payload.RtnCode))
  );
}

function hasReceipt(payment: Attempt) {
  return payment.status === 'paid' || payment.status === 'duplicate_paid';
}

export function blockingRefillPayments(order: { paidAt: Date | null; payments?: Attempt[] }) {
  const attempts = order.payments ?? [];
  const count = attempts.filter(p => hasReceipt(p) || isUnresolvedRefillPayment(p)).length;
  return order.paidAt && count === 0 ? 1 : count;
}

export function refillPaymentState(order: {
  status: string;
  orderType: string;
  deliveryMode: string;
  baseAmount: number;
  totalAmount: number;
  extraAmount: number;
  paidAt: Date | null;
  payments?: RefillPaymentSnapshot[];
}) {
  const payments = order.payments ?? [];
  const topup = order.status === 'awaiting_extra_payment';
  const basePaid = payments.some(p => p.purpose === 'refill' && p.status === 'paid' && p.amount === REFILL_PRICES.exchange);
  const validTopup = topup && Boolean(order.paidAt) && order.orderType === 'exchange' && order.deliveryMode === 'exchange'
    && order.baseAmount === REFILL_PRICES.exchange && order.totalAmount === REFILL_PRICES.exchange
    && order.extraAmount === 0 && basePaid;
  const alreadyPaid = (!topup && Boolean(order.paidAt)) ||
    payments.some(p => (!topup || p.purpose === 'extra_topup') && hasReceipt(p));
  const unpaid = ['draft', 'payment_failed', 'payment_pending'].includes(order.status);
  const paymentPending = order.status === 'payment_pending' || (unpaid && alreadyPaid) ||
    ((unpaid || topup) && payments.some(isUnresolvedRefillPayment));
  return {
    alreadyPaid,
    paymentPending,
    canPay: !alreadyPaid && !paymentPending && (unpaid || validTopup),
    extraDueAmount: validTopup && !alreadyPaid ? REFILL_PRICES.extraTopup : 0,
  };
}
