import type { Prisma } from '@prisma/client';
import type { LedgerSourceType } from '@/lib/jar-exchange/constants';
import { getStorePointsBalance, recordStorePointsAttribution } from '@/lib/jar-exchange/store-points';

type Db = Prisma.TransactionClient;

export async function getPointsSnapshot(db: Db, customerId: string) {
  return db.memberPointsLedger.findFirst({
    where: { customerId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, balanceAfter: true, createdAt: true },
  });
}

/** 全部門市的歷史帳面餘額。不可作為會員在單一門市的可用點數。 */
export async function getPointsBalance(db: Db, customerId: string): Promise<number> {
  return (await getPointsSnapshot(db, customerId))?.balanceAfter ?? 0;
}

type LedgerInput = {
  customerId: string;
  /** 由交易在會員鎖內確認的店家識別，不可取自表單。 */
  storeKey: string;
  sourceType: LedgerSourceType;
  sourceRefId?: string | null;
  pointsChange: number;
  note?: string | null;
  createdByUserId?: string | null;
};

export async function appendPointsLedger(db: Db, input: LedgerInput) {
  const { ledger, storeBalanceBefore, storeBalanceAfter } = await appendLinkedPointsLedger(db, input, async () => input);
  return { ...ledger, storeBalanceBefore, storeBalanceAfter };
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
  const [stamp] = await db.$queryRaw<{ ledgerTime: Date }[]>`
    SELECT clock_timestamp() AS "ledgerTime"
    FROM (
      SELECT pg_advisory_xact_lock(hashtextextended(${`member-points:${input.customerId}`}, 0))
    ) AS member_points_lock
  `;

  if (!input.storeKey?.trim()) throw new Error('請先確認會員的合作店家');
  const latest = await getPointsSnapshot(db, input.customerId);
  const balance = latest?.balanceAfter ?? 0;
  const balanceAfter = balance + input.pointsChange;
  if (balanceAfter < 0) {
    throw new InsufficientPointsError('點數不足');
  }
  // 先確認本店可扣，再建立券或獎勵。總帳另含其他門市及待核對舊點。
  const storeBalanceBefore = input.pointsChange < 0 || input.sourceType === 'manual_adjustment'
    ? await getStorePointsBalance(db, input.customerId, input.storeKey)
    : undefined;
  if (input.pointsChange < 0 && (storeBalanceBefore ?? 0) < -input.pointsChange) {
    throw new InsufficientPointsError('本店點數不足');
  }
  const source = await prepare(latest);

  // PostgreSQL now() 是交易開始時間。較早開始的交易可能較晚拿到鎖，
  // 流水要按實際入帳順序排列，才不會重用上一筆總額或已消耗的確認按鈕。
  const createdAt = new Date(Math.max(
    stamp?.ledgerTime?.getTime() ?? Date.now(),
    (latest?.createdAt?.getTime() ?? 0) + 1,
  ));
  const ledger = await db.memberPointsLedger.create({
    data: {
      customerId: input.customerId,
      sourceType: input.sourceType,
      sourceRefId: source.sourceRefId ?? null,
      pointsChange: input.pointsChange,
      balanceAfter,
      createdAt,
      note: source.note ?? null,
      createdByUserId: input.createdByUserId ?? null,
    },
  });
  // 序號、換罐訂單及店家券已有可追溯的原店。其他流水保留來源編號，
  // 另在同一交易寫入店家歸屬，避免換店後把舊點轉到現店。
  if (input.sourceType === 'manual_adjustment' || input.sourceType === 'reward_redemption' ||
      input.sourceType === 'campaign_bonus') {
    await recordStorePointsAttribution(db, ledger.id, input.storeKey);
  }
  const storeBalanceAfter = await getStorePointsBalance(db, input.customerId, input.storeKey);
  return { ledger, source, storeBalanceBefore, storeBalanceAfter };
}

export class InsufficientPointsError extends Error {}
