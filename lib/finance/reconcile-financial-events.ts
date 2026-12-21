import { REFILL_PRICES } from '../refill/constants';

type RefillReceipt = {
  paymentOrderId: string;
  amountTwd: number;
  purpose: string;
  month: string;
};

export type FinancialSourceFact = {
  shop?: {
    refunded: boolean;
    paidMonth: string;
    inPeriod: boolean;
    merchandiseTwd: number | null;
    shippingTwd: number | null;
  } | null;
  refillPayments?: readonly RefillReceipt[] | null;
  refillOrder?: {
    orderType: string; deliveryMode: string; baseAmount: number; extraAmount: number; totalAmount: number;
    receiptCount: number; basePaid: number; topupPaid: number;
    completedAt: string | null; jarId: string | null; creditIds: string[];
  } | null;
  sourceKind: string;
  sourceId: string;
  amountTwd: number;
  merchantId: string | null;
};

export type FinancialEventFact = FinancialSourceFact & {
  eventId?: string;
  occurredAt?: Date;
  contextOnly?: boolean;
  reversesEventId?: string | null;
  paymentOrderId?: string | null;
  purpose?: string | null;
  month?: string | null;
  eventType: string;
  idempotencyKey: string;
};

type ReconciliationMismatchReason =
  | 'invalid_source_amount'
  | 'duplicate_events'
  | 'merchant_mismatch'
  | 'amount_mismatch'
  | 'payment_detail_mismatch';

type ReconciliationRow = FinancialSourceFact & {
  actualAmountTwd: number;
  eventCount: number;
  originalEventId?: string;
  originalAmountTwd?: number;
  shopMovements?: Array<{
    eventId: string; month: string; amountTwd: number;
    merchandiseTwd: number | null; shippingTwd: number | null;
  }>;
};

function sourceKey(sourceKind: string, sourceId: string): string {
  return `${sourceKind}:${sourceId}`;
}

// A single order can have a base receipt and a later surcharge. Equal net
// totals do not prove the right receipts were posted to the right month.
function receiptMatch(source: FinancialSourceFact, events: FinancialEventFact[]) {
  const receipts = source.refillPayments;
  if (!receipts?.length || receipts.length !== events.length) return false;
  // An extra payment can be the sole in-period row. Check the entire order
  // independently, without adding any out-of-period receipts to the report.
  const order = source.refillOrder;
  if (order) {
    if (order.orderType !== 'first' && order.orderType !== 'exchange') return false;
    const base = REFILL_PRICES[order.orderType];
    const topup = order.orderType === 'exchange' && order.deliveryMode === 'first' ? REFILL_PRICES.extraTopup : 0;
    if ((!topup && order.deliveryMode !== order.orderType) ||
        order.baseAmount !== base || order.extraAmount !== topup || order.totalAmount !== base + topup ||
        order.basePaid !== base || order.topupPaid !== topup || order.receiptCount !== (topup ? 2 : 1)) return false;
  }
  if (new Set(receipts.map(row => row.purpose)).size !== receipts.length) return false;
  const remaining = new Map(receipts.map(row => [row.paymentOrderId, row]));
  if (remaining.size !== receipts.length) return false;
  for (const event of events) {
    if (!event.paymentOrderId) return false;
    const receipt = remaining.get(event.paymentOrderId);
    if (!receipt || !['refill', 'extra_topup'].includes(receipt.purpose) ||
        !Number.isSafeInteger(receipt.amountTwd) || receipt.amountTwd <= 0 ||
        receipt.purpose !== event.purpose || receipt.amountTwd !== event.amountTwd ||
        !receipt.month || receipt.month !== event.month) return false;
    remaining.delete(event.paymentOrderId);
  }
  return remaining.size === 0;
}

// A refund is a signed movement in its own month. A receipt before the
// reporting boundary may prove the link but cannot add revenue again.
function shopMovements(source: FinancialSourceFact, entries: FinancialEventFact[]) {
  const shop = source.shop;
  if (!shop || !Number.isSafeInteger(source.amountTwd) || source.amountTwd <= 0) return null;
  const { merchandiseTwd, shippingTwd } = shop;
  if (merchandiseTwd !== null || shippingTwd !== null) {
    if (merchandiseTwd === null || shippingTwd === null ||
        !Number.isSafeInteger(merchandiseTwd) || !Number.isSafeInteger(shippingTwd) ||
        merchandiseTwd < 0 || shippingTwd < 0 || merchandiseTwd + shippingTwd !== source.amountTwd) return null;
  }
  const receipt = entries.find(e => e.eventType === 'payment_confirmed');
  const refund = entries.find(e => e.eventType === 'reversal');
  if (entries.length !== (shop.refunded ? 2 : 1) || !receipt?.eventId || receipt.reversesEventId ||
      !receipt.month || receipt.month !== shop.paidMonth || receipt.amountTwd !== source.amountTwd ||
      Boolean(receipt.contextOnly) !== !shop.inPeriod || Boolean(refund) !== shop.refunded) return null;
  if (refund && (!refund.eventId || refund.eventId === receipt.eventId || refund.contextOnly ||
      refund.reversesEventId !== receipt.eventId || refund.amountTwd !== -source.amountTwd ||
      !refund.month || refund.month < receipt.month || !refund.occurredAt || !receipt.occurredAt ||
      refund.occurredAt < receipt.occurredAt)) return null;
  const movements: NonNullable<ReconciliationRow['shopMovements']> = [];
  for (const event of [receipt, refund]) {
    if (!event?.eventId || !event.month || event.contextOnly) continue;
    const sign = event === receipt ? 1 : -1;
    movements.push({
      eventId: event.eventId, month: event.month, amountTwd: event.amountTwd,
      merchandiseTwd: merchandiseTwd === null ? null : sign * merchandiseTwd,
      shippingTwd: shippingTwd === null ? null : sign * shippingTwd,
    });
  }
  const expected = (shop.inPeriod ? source.amountTwd : 0) - (shop.refunded ? source.amountTwd : 0);
  return { originalEventId: receipt.eventId, originalAmountTwd: source.amountTwd,
    amountTwd: expected, shopMovements: movements };
}

export function reconcileFinancialEvents(input: {
  sources: readonly FinancialSourceFact[];
  events: readonly FinancialEventFact[];
}) {
  const receipts = input.events.filter(event => event.eventType === 'payment_confirmed' ||
    (event.sourceKind === 'line_shop' && event.eventType === 'reversal'));
  const paidEvents = receipts.filter(event => !event.contextOnly);
  const sourcesByKey = new Map(
    [...input.sources]
      .sort((a, b) => sourceKey(a.sourceKind, a.sourceId).localeCompare(sourceKey(b.sourceKind, b.sourceId)))
      .map((source) => [sourceKey(source.sourceKind, source.sourceId), source]),
  );
  const eventsByKey = new Map<string, FinancialEventFact[]>();
  for (const event of receipts) {
    const key = sourceKey(event.sourceKind, event.sourceId);
    eventsByKey.set(key, [...(eventsByKey.get(key) ?? []), event]);
  }

  const matched: ReconciliationRow[] = [];
  const missing: FinancialSourceFact[] = [];
  const mismatched: Array<ReconciliationRow & { reason: ReconciliationMismatchReason }> = [];

  for (const [key, source] of sourcesByKey) {
    const events = eventsByKey.get(key) ?? [];
    if (events.length === 0) {
      missing.push(source);
      continue;
    }

    const current = events.filter(event => !event.contextOnly);
    const actualAmountTwd = current.reduce((sum, event) => sum + event.amountTwd, 0);
    const row = { ...source, actualAmountTwd, eventCount: current.length };
    const idempotencyKeys = new Set(events.map((event) => event.idempotencyKey));
    const merchantsMatch = events.every((event) => event.merchantId === source.merchantId);
    if (!Number.isSafeInteger(source.amountTwd)) {
      mismatched.push({ ...row, reason: 'invalid_source_amount' });
    } else if (idempotencyKeys.size !== events.length) {
      mismatched.push({ ...row, reason: 'duplicate_events' });
    } else if (!merchantsMatch) {
      mismatched.push({ ...row, reason: 'merchant_mismatch' });
    } else if (source.sourceKind === 'line_shop' && source.shop) {
      const verified = shopMovements(source, events);
      if (!verified) mismatched.push({ ...row, reason: 'payment_detail_mismatch' });
      else if (verified.amountTwd !== actualAmountTwd) mismatched.push({ ...row, reason: 'amount_mismatch' });
      else matched.push({ ...row, ...verified });
    } else if (events.some(event => event.eventType !== 'payment_confirmed')) {
      mismatched.push({ ...row, reason: 'payment_detail_mismatch' });
    } else if (actualAmountTwd !== source.amountTwd) {
      mismatched.push({ ...row, reason: 'amount_mismatch' });
    } else if (source.sourceKind === 'refill' && !receiptMatch(source, events)) {
      mismatched.push({ ...row, reason: 'payment_detail_mismatch' });
    } else {
      matched.push(row);
    }
  }

  const unexpected = paidEvents
    .filter((event) => !sourcesByKey.has(sourceKey(event.sourceKind, event.sourceId)))
    .sort((a, b) => sourceKey(a.sourceKind, a.sourceId).localeCompare(sourceKey(b.sourceKind, b.sourceId)));

  return {
    summary: {
      sourceCount: input.sources.length,
      eventCount: paidEvents.length,
      matchedCount: matched.length,
      missingCount: missing.length,
      mismatchCount: mismatched.length,
      unexpectedCount: unexpected.length,
    },
    matched,
    missing,
    mismatched,
    unexpected,
  };
}
