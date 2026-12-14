import assert from 'node:assert/strict';
import test from 'node:test';
import { lockRefillOwner, rethrowRefillConflict } from '../write-owner';
import { RefillError } from '../errors';

function fake(ids: string[]) {
  return {
    calls: 0,
    async $queryRaw<T>(parts: TemplateStringsArray, ...values: unknown[]): Promise<T> {
      this.calls++;
      assert.deepEqual(values, ['verified']);
      assert.match(parts.join('?').trim().replace(/\s+/g,' '),
        /^SELECT "id" FROM "Customer" WHERE "lineUserId" = \? ORDER BY "id" LIMIT 2 FOR SHARE$/);
      return ids.map(id => ({ id })) as T;
    },
  };
}

test('invalid verified IDs fail before any query', async () => {
  const tx = fake([]);
  for (const bad of ['', ' ', ' padded', 'padded ']) {
    await assert.rejects(lockRefillOwner(tx, bad, 'verified'), {status:401});
    await assert.rejects(lockRefillOwner(tx, 'a', bad), {status:401});
  }
  assert.equal(tx.calls, 0);
});

test('missing, reassigned or duplicate owners always fail closed', async () => {
  for (const rows of [[], ['b'], ['a','b'], ['b','a']]) {
    await assert.rejects(lockRefillOwner(fake(rows), 'a', 'verified'),
      {code:'LINE_BINDING_CHANGED', status:401});
  }
});

test('verified retries recheck ownership every time and reject a subsequent change', async () => {
  const ids = ['a'];
  const tx = fake(ids);
  await lockRefillOwner(tx, 'a', 'verified');
  await lockRefillOwner(tx, 'a', 'verified');
  ids[0] = 'b';
  await assert.rejects(lockRefillOwner(tx, 'a', 'verified'), {status:401});
  assert.equal(tx.calls, 3);
});

test('only serialization conflicts become a retry and unrelated errors propagate', () => {
  assert.throws(() => rethrowRefillConflict({code:'P2034'}), {status:409,code:'REFILL_RETRY'});
  for (const e of [new Error('mock'), new RefillError('mock','ORDER_NOT_FOUND',404)]) {
    assert.throws(() => rethrowRefillConflict(e), error => error === e);
  }
});
