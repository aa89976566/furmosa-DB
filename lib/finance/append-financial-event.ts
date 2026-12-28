import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';

export type AppendFinancialEventInput = {
  orderId: string | null;
  refillOrderId: string | null;
  merchantId: string | null;
  sourceKind: string;
  eventType: string;
  amountTwd: number;
  idempotencyKey: string;
  occurredAt: Date;
  actorType: string;
  actorId: string | null;
  metadata: Prisma.InputJsonValue;
  reversesEventId?: string | null;
};

type FinancialEventTx = Pick<Prisma.TransactionClient, 'financialEvent'>;

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && (error as { code?: unknown }).code === 'P2002';
}

function comparableEvent(event: Pick<
  AppendFinancialEventInput,
  'orderId' | 'refillOrderId' | 'merchantId' | 'sourceKind' | 'eventType' | 'amountTwd' | 'idempotencyKey' | 'reversesEventId'
>) {
  return {
    orderId: event.orderId,
    refillOrderId: event.refillOrderId,
    merchantId: event.merchantId,
    sourceKind: event.sourceKind,
    eventType: event.eventType,
    amountTwd: event.amountTwd,
    idempotencyKey: event.idempotencyKey,
    reversesEventId: event.reversesEventId ?? null,
  };
}

export function financialLedgerDualWriteEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.FINANCIAL_LEDGER_DUAL_WRITE === '1';
}

/**
 * Append a payment fact in the same transaction as its source state change.
 * The feature flag defaults to off so deployments without the additive table
 * never attempt a ledger query.
 */
export async function appendFinancialEventTx(
  tx: FinancialEventTx,
  input: AppendFinancialEventInput,
  options: { enabled?: boolean } = {},
): Promise<
  | { outcome: 'disabled' }
  | { outcome: 'created'; eventId: string }
  | { outcome: 'already_recorded'; eventId: string }
> {
  const enabled = options.enabled ?? financialLedgerDualWriteEnabled();
  if (!enabled) return { outcome: 'disabled' };

  if (!Number.isSafeInteger(input.amountTwd)) {
    throw new Error('財務流水金額必須是安全整數');
  }
  if (Boolean(input.orderId) === Boolean(input.refillOrderId)) {
    throw new Error('財務流水來源只能擇一');
  }

  const existing = await tx.financialEvent.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (!isDeepStrictEqual(comparableEvent(existing), comparableEvent(input))) {
      throw new Error(`財務流水冪等鍵已存在但內容不一致：${input.idempotencyKey}`);
    }
    return { outcome: 'already_recorded', eventId: existing.id };
  }

  try {
    const created = await tx.financialEvent.create({ data: input });
    return { outcome: 'created', eventId: created.id };
  } catch (error) {
    if (!isUniqueConstraintError(error)) throw error;
    throw new Error(`財務流水同時寫入衝突，請安全重試：${input.idempotencyKey}`);
  }
}
