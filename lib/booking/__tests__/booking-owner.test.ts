import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Prisma } from '@prisma/client';
import { findOrCreateCustomerByPhone } from '../service';

const phone = '0000000000';
const input = { name: '測試', phone, petName: '新名字', lineUserId: 'U-test' };
const member = { id: 'one', phone, lineUserId: 'U-test', petName: null, points: 51 };
type Row = Omit<typeof member, 'lineUserId'> & { lineUserId: string | null };

function isolated(candidates: Row[], owners: Row[]) {
  const writes: string[] = [];
  const tx = {
    customer: {
      findMany: async ({ where, select, take }: {
        where?: { lineUserId?: string }; select?: { customerId?: boolean }; take?: number;
      }) => {
        if (select?.customerId) return [];
        if (!where?.lineUserId) return candidates;
        assert.equal(take, 2);
        return owners.filter(row => row.lineUserId === where.lineUserId).slice(0, take);
      },
      update: async () => { writes.push('update'); throw new Error('unexpected update'); },
      updateMany: async () => { writes.push('unlink'); throw new Error('unexpected unlink'); },
      create: async ({ data }: { data: Row }) => { writes.push('create'); return data; },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, writes };
}

it('does not claim an existing phone, even after retry with matching name', async () => {
  const { tx, writes } = isolated([{ ...member, lineUserId: null }], []);
  for (let n = 0; n < 2; n++) {
    await assert.rejects(findOrCreateCustomerByPhone(input, tx), /身分確認/);
  }
  assert.deepEqual(writes, []);
});

it('blocks conflicting owners, suffix-only matches and duplicate LINE identities', async () => {
  const other = { ...member, id: 'two' };
  const mismatch = { ...member, phone: '1000000000' };
  for (const { tx, writes } of [
    isolated([member], [other]), isolated([], [other]), isolated([mismatch], [mismatch]),
    isolated([member], [member, other]), isolated([member, { ...other, lineUserId: 'U-other' }], [member]),
  ]) {
    await assert.rejects(findOrCreateCustomerByPhone(input, tx), /身分確認/);
    assert.deepEqual(writes, []);
  }
});

it('blocks the former account and preserves the verified owner on retries', async () => {
  const current = { ...member, lineUserId: 'U-new' };
  const { tx, writes } = isolated([current], [current]);
  await assert.rejects(findOrCreateCustomerByPhone(input, tx), /身分確認/);
  for (let n = 0; n < 2; n++) {
    const row = await findOrCreateCustomerByPhone({ ...input, lineUserId: 'U-new' }, tx);
    assert.equal(row, current);
  }
  assert.deepEqual(writes, []);
  assert.deepEqual(current, { ...member, lineUserId: 'U-new' });
});

it('keeps new verified bookings and guest bookings without modifying an existing profile', async () => {
  const fresh = isolated([], []);
  assert.equal((await findOrCreateCustomerByPhone(input, fresh.tx)).lineUserId, input.lineUserId);
  assert.deepEqual(fresh.writes, ['create']);
  const guest = isolated([member], []);
  await findOrCreateCustomerByPhone({ ...input, lineUserId: null }, guest.tx);
  assert.deepEqual(guest.writes, []);
});
