import type { Prisma } from '@prisma/client';
import { formatRefillOrderNo } from './refill-view';
import { classifyPaymentOrder, type LedgerEntry } from './store-ledger';

type Window = { merchantId: string; periodStart: Date; periodEnd: Date };

// Only the shop's on-screen view receives these warnings. Reconciliation
// sources, drafts, settlement locks and balance totals must not consume them.
export async function refillReviewDisplay(
  db: Pick<Prisma.TransactionClient, 'paymentOrder'>, scope: Window, entries: LedgerEntry[],
) {
  const { merchantId, periodStart: gte, periodEnd: lte } = scope;
  if (!merchantId) return entries;
  const evidence = {
    merchantId, actorType: 'ecpay', success: false,
    action: { in: ['ecpay_order_requires_review', 'ecpay_closed_payment_requires_review',
      'ecpay_duplicate_payment_requires_refund'] },
  };
  const attempts = await db.paymentOrder.findMany({
    where: {
      refillOrder: { merchantId }, provider: 'ecpay', purpose: { in: ['refill', 'extra_topup'] },
      status: { not: 'paid' },
      AND: [
        { OR: [{ status: 'duplicate_paid' }, { auditLogs: { some: evidence } }] },
        { OR: [{ createdAt: { gte, lte } }, { paidAt: { gte, lte } },
          { auditLogs: { some: { ...evidence, createdAt: { gte, lte } } } }] },
      ],
    },
    select: {
      id: true, purpose: true, status: true, amount: true, provider: true, paidAt: true, createdAt: true,
      // Never send the raw callback or staff notes to the shop. Resolve the
      // first matching warning across all months, independent of redelivery.
      auditLogs: { where: evidence, orderBy: { createdAt: 'asc' }, select: { refillOrderId: true, createdAt: true } },
      refillOrder: { select: {
        id: true, merchantId: true, orderType: true, createdAt: true, customerId: true,
        customer: { select: { name: true } },
      } },
    },
  });
  const disputed = new Set<string>();
  const orders = new Set<string>();
  const display: LedgerEntry[] = [];
  for (const payment of attempts) {
    const order = payment.refillOrder;
    if (order.merchantId !== merchantId || payment.status === 'paid') continue;
    const first = payment.auditLogs.find(row => row.refillOrderId === order.id);
    if (!first && payment.status !== 'duplicate_paid') continue;
    const occurred = payment.status === 'duplicate_paid' && payment.paidAt
      ? payment.paidAt : first?.createdAt ?? payment.createdAt;
    disputed.add(payment.id);
    if (payment.purpose === 'refill') orders.add(order.id);
    if (occurred < gte || occurred > lte) continue;
    const entry = classifyPaymentOrder({
      id: payment.id, purpose: payment.purpose === 'refill' ? 'refill' : 'extra_topup',
      status: payment.status, reviewRequired: true, amount: payment.amount, provider: payment.provider,
      paidAt: payment.paidAt, createdAt: payment.createdAt,
      refillOrderId: order.id, refillDisplay: formatRefillOrderNo(order.id, order.createdAt),
      refillOrderType: order.orderType, storeId: merchantId,
      customerId: order.customerId, customerName: order.customer.name, jarSerial: null,
    });
    if (entry) display.push({ ...entry, occurredAt: occurred });
  }
  if (!disputed.size) return entries;
  return entries.filter(row =>
    !(row.sourceKind === 'payment' && disputed.has(row.sourceId)) &&
    !(row.sourceKind === 'unpaid_refill' && row.relatedOrderId && orders.has(row.relatedOrderId)),
  ).concat(display);
}
