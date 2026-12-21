import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { entryTimingHeader, entryTimingHeaders, entryTimingSummary, markEntryClock } from '../preview-entry-clock';

const load = createRequire(import.meta.url);
const sample = '700,100,200,40,500';
const line = 'rf1216-entry prior=700 boot=100 init=200 ready=40 receipt=500 total=1540';

test('兩份文件與兩個獨立模組共用計時，只傳一次相對毫秒', t => {
  const path = load.resolve('../preview-entry-clock');
  const original = load.cache[path];
  delete load.cache[path];
  const sdk = load(path) as typeof import('../preview-entry-clock');
  assert.notEqual(sdk.markEntryClock, markEntryClock);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (original) load.cache[path] = original;
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let stored: string | null = null;
  const sessionStorage = {
    getItem: () => stored, setItem: (_: string, value: string) => { stored = value; }, removeItem: () => { stored = null; },
  };
  let elapsed = 0;
  function start(origin: number, primary: boolean) {
    elapsed = 100;
    const value = { performance: { timeOrigin: origin, now: () => elapsed }, sessionStorage };
    Object.defineProperty(globalThis, 'window', { configurable: true, value });
    sdk.startEntryClock(primary);
  }
  function finish() {
    elapsed = 300; sdk.markEntryClock('init');
    elapsed = 340; markEntryClock('read');
    elapsed = 840; markEntryClock('paint');
  }
  start(1000, true);
  start(1500, true);
  assert.equal(stored, '1500');
  start(2200, false);
  assert.equal(stored, null);
  finish();
  assert.deepEqual(entryTimingHeaders(), { [entryTimingHeader]: sample });
  assert.deepEqual(entryTimingHeaders(), {});
  start(5000, true);
  start(36000, false);
  finish();
  assert.deepEqual(entryTimingHeaders(), { [entryTimingHeader]: '0,100,200,40,500' });
  start(38000, false);
  sdk.markEntryClock('init');
  markEntryClock('paint');
  assert.deepEqual(entryTimingHeaders(), {});
  start(39000, false);
  finish();
  elapsed += 30_000;
  assert.deepEqual(entryTimingHeaders(), {});
});

test('只接受五段有限整數的相對時間', () => {
  assert.equal(entryTimingSummary(sample), line);
  for (const invalid of [null, '', '0,0,0,0,0', '1,2,3,4', '1,2,3,4,5,6', '01,2,3,4,5', '-1,2,3,4,5',
    '0.5,2,3,4,5', '3e2,2,3,4,5', '30000,1,1,1,1', '1,2,3,4,member', sample + '\npath']) {
    assert.equal(entryTimingSummary(invalid), null);
  }
});

test('僅獨立 Preview 已驗證會員查詢輸出計時，其他回應維持原狀', async t => {
  function stub(name: string, exports: object) {
    const path = load.resolve(name);
    const previous = load.cache[path];
    const fake = new Module(path);
    fake.exports = exports;
    fake.loaded = true;
    load.cache[path] = fake;
    t.after(() => { if (previous) load.cache[path] = previous; else delete load.cache[path]; });
  }
  stub('@/lib/line/liff-customer', {
    getLineMemberDashboard: async (id: string) => {
      if (id === 'expired') throw Error('expired');
      return { registered: id === 'member' };
    },
    moreMemberPreorders: async () => ({ orders: [] }),
  });
  stub('@/lib/line/reward-menu', { listActiveRewardsForLine: () => assert.fail() });
  const { POST } = load('@/app/api/line/liff/me/route') as typeof import('@/app/api/line/liff/me/route');
  const log = t.mock.method(console, 'info', () => {});
  const env = process.env;
  t.after(() => { process.env = env; });
  const preview = { ...env, APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216' };
  const read = (idToken = 'member', timing = sample, ordersAfter?: string) => POST(new Request('https://offline.test/', {
    method: 'POST', headers: { [entryTimingHeader]: timing },
    body: JSON.stringify({ idToken, includeRewards: false, ordersAfter }),
  }));
  for (const other of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }, { VERCEL_GIT_COMMIT_REF: 'other' }]) {
    process.env = { ...preview, ...other };
    assert.equal((await read()).status, 200);
  }
  process.env = preview;
  assert.equal((await read('expired')).status, 400);
  await read('guest');
  await read('member', '1,2,3,4,private');
  await read('member', sample, 'next');
  assert.equal(log.mock.callCount(), 0);
  assert.deepEqual(await (await read()).json(), { dashboard: { registered: true }, rewards: [] });
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [[line]]);
});
