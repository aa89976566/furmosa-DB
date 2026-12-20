type RefillReceipt = {
  paymentOrderId: string;
  amountTwd: number;
  purpose: string;
  month: string;
};

export type FinancialSourceFact = {
  refillPayments?: readonly RefillReceipt[] | null;
  sourceKind: string;
  sourceId: string;
  amountTwd: number;
  merchantId: string | null;
};

export type FinancialEventFact = FinancialSourceFact & {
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
};

function sourceKey(sourceKind: string, sourceId: string): string {
  return `${sourceKind}:${sourceId}`;
}

// A single order can have a base receipt and a later surcharge. Equal net
// totals do not prove the right receipts were posted to the right month.
function receiptMatch(source: FinancialSourceFact, events: FinancialEventFact[]) {
  const receipts = source.refillPayments;
  if (!receipts?.length || receipts.length !== events.length) return false;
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

export function reconcileFinancialEvents(input: {
  sources: readonly FinancialSourceFact[];
  events: readonly FinancialEventFact[];
}) {
  const paidEvents = input.events.filter((event) => event.eventType === 'payment_confirmed');
  const sourcesByKey = new Map(
    [...input.sources]
      .sort((a, b) => sourceKey(a.sourceKind, a.sourceId).localeCompare(sourceKey(b.sourceKind, b.sourceId)))
      .map((source) => [sourceKey(source.sourceKind, source.sourceId), source]),
  );
  const eventsByKey = new Map<string, FinancialEventFact[]>();
  for (const event of paidEvents) {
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

    const actualAmountTwd = events.reduce((sum, event) => sum + event.amountTwd, 0);
    const row = { ...source, actualAmountTwd, eventCount: events.length };
    const idempotencyKeys = new Set(events.map((event) => event.idempotencyKey));
    const merchantsMatch = events.every((event) => event.merchantId === source.merchantId);
    if (!Number.isSafeInteger(source.amountTwd)) {
      mismatched.push({ ...row, reason: 'invalid_source_amount' });
    } else if (idempotencyKeys.size !== events.length) {
      mismatched.push({ ...row, reason: 'duplicate_events' });
    } else if (!merchantsMatch) {
      mismatched.push({ ...row, reason: 'merchant_mismatch' });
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
