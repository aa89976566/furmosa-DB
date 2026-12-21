import assert from 'node:assert/strict';
import test from 'node:test';
import { readHqPage, HQ_READ_BUSY, sharePendingHqTotal } from '../hq-read-load';

test('three concurrent HQ pages share only an unfinished company total', async () => {
  let queries = 0;
  const load = sharePendingHqTotal(async () => ++queries);
  assert.deepEqual(await Promise.all([load(), load(), load()]), [1, 1, 1]);
  assert.equal(await load(), 2);
  const separate = sharePendingHqTotal(async () => ++queries);
  assert.deepEqual(await Promise.all([load(), separate()]), [3, 4]);
});

test('a failed summary never pins a rejected promise', async () => {
  let queries = 0;
  const load = sharePendingHqTotal(async () => {
    if (++queries === 1) throw new Error('offline');
    return 17;
  });
  await assert.rejects(Promise.all([load(), load()]), /offline/);
  assert.equal(await load(), 17);
  assert.equal(queries, 2);
});

test('a busy pool retries only the affected read and never shares store rows', async () => {
  let attempts = 0;
  const [a, b] = await Promise.all([
    readHqPage(async () => {
      if (++attempts === 1) throw { code: 'P2024' };
      return ['store A'];
    }),
    readHqPage(async () => ['store B']),
  ]);
  assert.deepEqual(a, ['store A']);
  assert.deepEqual(b, ['store B']);
  assert.equal(attempts, 2);
});

test('sustained pool exhaustion is distinct from an empty ledger or a missing store', async () => {
  let attempts = 0;
  assert.equal(await readHqPage(async () => {
    attempts++;
    throw { code: 'P2024' };
  }), HQ_READ_BUSY);
  assert.equal(attempts, 2);
  assert.deepEqual(await readHqPage(async () => []), []);
  assert.equal(await readHqPage(async () => null), null);
});

test('do not retry or hide other errors such as access failures', async () => {
  for (const code of ['P2002', 'P2025', 'FORBIDDEN']) {
    let attempts = 0;
    await assert.rejects(readHqPage(async () => {
      attempts++;
      throw Object.assign(new Error('blocked'), { code });
    }), { code });
    assert.equal(attempts, 1);
  }
});
