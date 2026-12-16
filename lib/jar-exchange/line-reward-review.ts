import { createHash, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { getPointsSnapshot, lockMemberPoints } from './points';

type Balance = Awaited<ReturnType<typeof getPointsSnapshot>>;
export type LineRewardReview = Balance & { tag: string; nonce: string };
export const STALE_REVIEW = '這張確認卡已處理過或資料有變動，這次沒有再扣點。請重新查看兌換獎勵。';

// Match the exact card to the member, selected item and ledger entry. The two
// postback values are opaque. They never supply a price, identity or balance.
export function makeLineRewardReview(
  customerId: string, balance: Balance, item: string, nonce?: string | null,
): LineRewardReview {
  const key = nonce && /^[a-f0-9]{16}$/.test(nonce) ? nonce : randomBytes(8).toString('hex');
  const tag = createHash('sha256').update(JSON.stringify([
    customerId, balance.ledgerId, balance.pointsBalance, item, key,
  ])).digest('hex').slice(0, 20);
  return { ...balance, tag, nonce: key };
}

// Confirm and cancel share an existing audit primary key. Only one can win.
// A failed redemption also rolls back this entry in the same transaction.
export async function claimLineRewardDecision(
  db: Prisma.TransactionClient, customerId: string, tag: string, decision: 'cancel' | 'confirm',
) {
  if (!/^[a-f0-9]{20}$/.test(tag)) return false;
  const id = createHash('sha256').update(JSON.stringify([customerId, tag])).digest('hex');
  const claimed = await db.refillAuditLog.createMany({
    data: [{ id: 'line-reward-' + id, action: 'line_reward_' + decision, actorType: 'customer', actorId: customerId }],
    skipDuplicates: true,
  });
  return claimed.count === 1;
}

export async function acceptLineRewardReview(
  tx: Prisma.TransactionClient, customerId: string, review: LineRewardReview,
) {
  await lockMemberPoints(tx, customerId);
  const latest = await getPointsSnapshot(tx, customerId);
  return latest.ledgerId === review.ledgerId && latest.pointsBalance === review.pointsBalance
    && claimLineRewardDecision(tx, customerId, review.tag, 'confirm');
}
