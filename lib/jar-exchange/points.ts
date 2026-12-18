import type { Prisma } from '@prisma/client';
import type { LedgerSourceType } from '@/lib/jar-exchange/constants';

type Db = Prisma.TransactionClient;

export async function getPointsSnapshot(db: Db, customerId: string) {
  return db.memberPointsLedger.findFirst({
    where: { customerId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, balanceAfter: true },
  });
}

export async function getPointsBalance(db: Db, customerId: string): Promise<number> {
  return (await getPointsSnapshot(db, customerId))?.balanceAfter ?? 0;
}

type LedgerInput = {
  customerId: string;
  sourceType: LedgerSourceType;
  sourceRefId?: string | null;
  pointsChange: number;
  note?: string | null;
  createdByUserId?: string | null;
};

export async function appendPointsLedger(db: Db, input: LedgerInput) {
  const { ledger } = await appendLinkedPointsLedger(db, input, async () => input);
  return ledger;
}

/** Issue a linked reward only after locking and checking this member's latest balance. */
export async function appendLinkedPointsLedger<T extends Pick<LedgerInput, 'sourceRefId' | 'note'>>(
  db: Db,
  input: Omit<LedgerInput, 'sourceRefId' | 'note'>,
  prepare: (latest: Awaited<ReturnType<typeof getPointsSnapshot>>) => Promise<T>,
) {
  // A LINE user can submit multiple serials in quick succession. Serialize
  // balance reads/writes per customer so concurrent transactions cannot both
  // calculate the same balanceAfter value.
  await db.$queryRaw`
    SELECT 1
    FROM (
      SELECT pg_advisory_xact_lock(hashtextextended(${`member-points:${input.customerId}`}, 0))
    ) AS member_points_lock
  `;

  const latest = await getPointsSnapshot(db, input.customerId);
  const balance = latest?.balanceAfter ?? 0;
  const balanceAfter = balance + input.pointsChange;
  if (balanceAfter < 0) {
    throw new InsufficientPointsError('點數不足');
  }
  const source = await prepare(latest);

  const ledger = await db.memberPointsLedger.create({
    data: {
      customerId: input.customerId,
      sourceType: input.sourceType,
      sourceRefId: source.sourceRefId ?? null,
      pointsChange: input.pointsChange,
      balanceAfter,
      note: source.note ?? null,
      createdByUserId: input.createdByUserId ?? null,
    },
  });
  return { ledger, source };
}

export class InsufficientPointsError extends Error {}
