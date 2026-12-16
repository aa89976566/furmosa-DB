import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Prisma } from '@prisma/client';
import {
  acceptLineRewardReview, claimLineRewardDecision, makeLineRewardReview,
} from '../line-reward-review';

const snapshot = { ledgerId: 'ledger-a', pointsBalance: 13 };
const member = 'test-only';
function fixture() {
  const ledger = { id: snapshot.ledgerId, balanceAfter: snapshot.pointsBalance };
  const keys = new Set<string>();
  const calls: string[] = [];
  const db = {
    $queryRaw: async () => { calls.push('lock'); },
    memberPointsLedger: { findFirst: async () => { calls.push('read'); return ledger; } },
    refillAuditLog: {
      createMany: async (args: { data: { id: string }[]; skipDuplicates: boolean }) => {
        calls.push('claim');
        assert.equal(args.skipDuplicates, true);
        const id = args.data[0].id;
        if (keys.has(id)) return { count: 0 };
        keys.add(id);
        return { count: 1 };
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { ledger, db, calls };
}

describe('LINE reward review', () => {
  it('binds the selection to the exact member, ledger, item and card', () => {
    const a = makeLineRewardReview(member, snapshot, 'gift');
    assert.equal(makeLineRewardReview(member, snapshot, 'gift', a.nonce).tag, a.tag);
    for (const other of [
      makeLineRewardReview('other', snapshot, 'gift', a.nonce),
      makeLineRewardReview(member, { ...snapshot, ledgerId: 'ledger-b' }, 'gift', a.nonce),
      makeLineRewardReview(member, { ...snapshot, pointsBalance: 14 }, 'gift', a.nonce),
      makeLineRewardReview(member, snapshot, 'coupon', a.nonce),
      makeLineRewardReview(member, snapshot, 'gift'),
    ]) assert.notEqual(other.tag, a.tag);
  });

  it('honors cancellation, permits a new review and rejects another tap on the same card', async () => {
    const { db } = fixture();
    const a = makeLineRewardReview(member, snapshot, 'gift');
    assert.equal(await claimLineRewardDecision(db, member, a.tag, 'cancel'), true);
    assert.equal(await acceptLineRewardReview(db, member, a), false);
    const b = makeLineRewardReview(member, snapshot, 'gift');
    assert.equal(await acceptLineRewardReview(db, member, b), true);
    assert.equal(await acceptLineRewardReview(db, member, b), false);
    assert.equal(await claimLineRewardDecision(db, member, b.tag, 'cancel'), false);
  });

  it('checks the ledger under the member lock even if the balance returns to 13', async () => {
    const { db, ledger, calls } = fixture();
    const a = makeLineRewardReview(member, snapshot, 'coupon');
    ledger.id = 'ledger-b';
    assert.equal(await acceptLineRewardReview(db, member, a), false);
    assert.deepEqual(calls, ['lock', 'read']);
    const next = makeLineRewardReview(member, { ...snapshot, ledgerId: 'ledger-b' }, 'coupon');
    assert.equal(await acceptLineRewardReview(db, member, next), true);
    assert.deepEqual(calls.slice(-3), ['lock', 'read', 'claim']);
  });
});
