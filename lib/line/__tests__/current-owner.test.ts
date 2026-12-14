import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { currentOwnerWhere } from '../current-owner';

function mockTx(ids: string[]) {
  return { customer: { findMany: async (args: unknown) => {
    assert.deepEqual(args, { where: { lineUserId: 'U-test' }, select: { id: true }, take: 2 });
    return ids.map(id => ({ id }));
  } } } as unknown as Prisma.TransactionClient;
}
test('rejects missing, reassigned or duplicate owners', async () => {
  for (const ids of [[], ['other'], ['member', 'other']]) {
    assert.equal(await currentOwnerWhere(mockTx(ids), 'member', 'U-test'), null);
  }
  assert.equal(await currentOwnerWhere(mockTx(['member']), 'member', ''), null);
});
test('returns both write conditions on legitimate retries and rejects stale ownership', async () => {
  const ids = ['member'];
  const tx = mockTx(ids);
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await currentOwnerWhere(tx, 'member', 'U-test'), { id: 'member', lineUserId: 'U-test' });
  }
  ids[0] = 'new-owner';
  assert.equal(await currentOwnerWhere(tx, 'member', 'U-test'), null);
});
