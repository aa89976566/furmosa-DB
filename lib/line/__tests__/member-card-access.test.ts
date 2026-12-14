import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { readOwnedCard } from '../member-card-access';

function fakeDb(start: string[], current: string[]) {
  const calls: string[] = [];
  const customer = (ids: string[], stage: string) => ({
    async findMany(query: unknown) {
      calls.push(stage);
      assert.deepEqual(query, { where: { lineUserId: 'U-test' }, select: { id: true }, take: 2 });
      return ids.map(id => ({ id }));
    },
  });
  const tx = { customer: customer(start, 'snapshot') };
  const db = {
    customer: customer(current, 'latest'),
    async $transaction(fn: (arg: typeof tx) => Promise<unknown>, options: unknown) {
      assert.deepEqual(options, { isolationLevel: 'RepeatableRead' });
      return fn(tx);
    },
  } as unknown as PrismaClient;
  return { db, calls, tx };
}

test('rejects empty or malformed subjects before member queries', async () => {
  const { db, calls } = fakeDb(['m'], ['m']);
  for (const uid of ['', ' ', ' U-test']) {
    await assert.rejects(readOwnedCard(db, 'm', uid, async () => assert.fail(),
      async () => assert.fail()), /會員關聯/);
  }
  assert.deepEqual(calls, []);
});

test('missing, duplicate and reassigned accounts cannot start history reads', async () => {
  for (const ids of [[], ['other'], ['m', 'other']]) {
    const { db, calls } = fakeDb(ids, ['m']);
    await assert.rejects(readOwnedCard(db, 'm', 'U-test', async () => assert.fail(),
      async () => assert.fail()), /會員關聯/);
    assert.deepEqual(calls, ['snapshot']);
  }
});

test('a change during reward or store lookup discards the entire response', async () => {
  for (const ids of [[], ['other'], ['m', 'other']]) {
    const latest = ['m'];
    const { db, calls } = fakeDb(['m'], latest);
    await assert.rejects(readOwnedCard(db, 'm', 'U-test', async () => ({ points: 17 }),
      async data => {
        calls.push('prepare');
        latest.splice(0, 1, ...ids);
        return data;
      }), /會員關聯/);
    assert.deepEqual(calls, ['snapshot', 'prepare', 'latest']);
  }
});

test('legitimate retries retain benefits and recheck each request outside the snapshot', async () => {
  const { db, calls, tx } = fakeDb(['m'], ['m']);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await readOwnedCard(db, 'm', 'U-test', async (client, owner) => {
      assert.equal(client, tx);
      assert.deepEqual(owner, {id:'m', lineUserId:'U-test'});
      return { points: 17, coupons: ['mock'] };
    }, async data => data);
    assert.deepEqual(result, { points: 17, coupons: ['mock'] });
  }
  assert.deepEqual(calls, ['snapshot', 'latest', 'snapshot', 'latest']);
});

test('a failed last owner lookup never falls back to the snapshot', async () => {
  const { db } = fakeDb(['m'], ['m']);
  const offline = new Error('test lookup failure');
  const failing = new Proxy(db, {
    get(target, key) {
      return key === 'customer' ? { findMany: async () => { throw offline; } } : Reflect.get(target, key);
    },
  });
  await assert.rejects(readOwnedCard(failing, 'm', 'U-test',
    async () => ({ points: 17 }), async data => data), offline);
});
