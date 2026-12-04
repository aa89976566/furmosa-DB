export type FinancialSourceFact = {
  sourceKind: string;
  sourceId: string;
  amountTwd: number;
  merchantId: string | null;
};

export type FinancialEventFact = FinancialSourceFact & {
  eventType: string;
  idempotencyKey: string;
};

type ReconciliationMismatchReason =
  | 'invalid_source_amount'
  | 'duplicate_events'
  | 'merchant_mismatch'
  | 'amount_mismatch';

type ReconciliationRow = FinancialSourceFact & {
  actualAmountTwd: number;
  eventCount: number;
};

function sourceKey(sourceKind: string, sourceId: string): string {
  return `${sourceKind}:${sourceId}`;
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
    if (!Number.isSafeInteger(source.amountTwd)) {
      mismatched.push({ ...row, reason: 'invalid_source_amount' });
    } else if (events.length > 1) {
      mismatched.push({ ...row, reason: 'duplicate_events' });
    } else if (events[0]?.merchantId !== source.merchantId) {
      mismatched.push({ ...row, reason: 'merchant_mismatch' });
    } else if (actualAmountTwd !== source.amountTwd) {
      mismatched.push({ ...row, reason: 'amount_mismatch' });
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
