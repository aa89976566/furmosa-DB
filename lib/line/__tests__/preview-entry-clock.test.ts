import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { POST } from '../../../app/api/line/liff/entry-timing/route';
import { entryTimingSummary, markEntryClock, startEntryClock, stopEntryClock } from '../preview-entry-clock';

const load = createRequire(import.meta.url);
const sample = '[100,600,75,25,200,40,500,40]';
const line = 'rf1216-entry firstBoot=100 redirect=600 ttfb=75 boot=25 init=200 ready=40 read=500 paint=40 total=1580';
const endpoint = '/api/line/liff/entry-timing';

test('兩份文件與兩個模組共用計時，畫面完成即送一次純毫秒，不需點會員中心', t => {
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
  const send = t.mock.fn(async (_: string, _options: RequestInit) => { throw Error('offline'); });
  let elapsed = 0;
  function start(origin: number, primary: boolean, ttfb?: number) {
    elapsed = 100;
    const performance = { timeOrigin: origin, now: () => elapsed, getEntriesByType: () => [{ responseStart: ttfb }] };
    const value = { performance, sessionStorage, fetch: send };
    Object.defineProperty(globalThis, 'window', { configurable: true, value });
    sdk.startEntryClock(primary);
  }
  function finish(paint = 880) {
    elapsed = 300; sdk.markEntryClock('init');
    elapsed = 340; markEntryClock('read');
    elapsed = 840; markEntryClock('response');
    elapsed = paint; markEntryClock('paint');
  }
  start(1000, true);
  start(1500, true);
  assert.equal(stored, '1500,1600');
  start(2200, false, 75);
  assert.equal(stored, null);
  finish();
  markEntryClock('paint');
  finish();
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls[0].arguments, [endpoint, {
    method: 'POST', mode: 'same-origin', redirect: 'error', keepalive: true, referrerPolicy: 'origin',
    headers: { 'Content-Type': 'application/json' }, body: sample,
  }]);
  assert.equal(window.__rf1216EntryTimes, undefined);

  start(5000, true);
  start(36000, false);
  finish();
  assert.equal(send.mock.calls[1].arguments[1].body, '[0,0,0,100,200,40,500,40]');
  start(38000, false);
  sdk.markEntryClock('init');
  markEntryClock('read');
  markEntryClock('paint');
  start(39000, false);
  finish(31_000);
  start(71000, false);
  finish(839);
  assert.equal(send.mock.callCount(), 2);

  start(72000, true, 65);
  start(72700, false, 75);
  finish();
  const request = send.mock.calls[2].arguments[1];
  assert.equal(request.body, sample);
  assert.equal(new Headers(request.headers).get('x-receipt-first-byte'), '65');
  assert.equal(stored, null);
  start(74000, false, 75);
  finish();
  assert.equal(new Headers(send.mock.calls[3].arguments[1].headers).has('x-receipt-first-byte'), false);
});

test('會員入口跨轉址獨立計時，完成與中斷各只送一次，不影響收據', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const saved = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  };
  const send = t.mock.fn(async (_: string, _options: RequestInit) => new Response(null, { status: 204 }));
  let elapsed = 100;
  function open(timeOrigin: number) {
    elapsed = 100;
    const performance = { timeOrigin, now: () => elapsed, getEntriesByType: () => [{ responseStart: 75 }] };
    const value = { performance, sessionStorage, fetch: send };
    Object.defineProperty(globalThis, 'window', { configurable: true, value });
  }
  open(1000);
  startEntryClock(true);
  assert.equal(window.__rf1216ProfileClock, undefined);
  open(1500);
  startEntryClock(true, 'profile');
  assert.equal(saved.get('rf1216:profile-start'), '1500,1600,1575');
  open(2200);
  startEntryClock(false, 'profile');
  assert.equal(window.__rf1216ProfileClock, true);
  assert.equal(saved.has('rf1216:profile-start'), false);
  elapsed = 300; markEntryClock('init');
  startEntryClock(false, 'profile');
  elapsed = 340; markEntryClock('read');
  elapsed = 840; markEntryClock('response');
  elapsed = 880; markEntryClock('paint');
  markEntryClock('paint');
  stopEntryClock('left');
  assert.equal(window.__rf1216ProfileClock, undefined);
  assert.equal(send.mock.callCount(), 1);
  const request = send.mock.calls[0].arguments[1];
  assert.equal(request.body, sample);
  assert.deepEqual(request.headers, {
    'Content-Type': 'application/json', 'X-Entry-View': 'profile', 'X-Receipt-First-Byte': '75',
  });

  open(5000);
  startEntryClock(true, 'profile');
  elapsed = 200; stopEntryClock('init-failed');
  stopEntryClock('left');
  markEntryClock('paint');
  assert.equal(send.mock.callCount(), 2);
  assert.equal(window.__rf1216ProfileClock, undefined);
  assert.deepEqual(send.mock.calls[1].arguments[1].headers, {
    'Content-Type': 'application/json', 'X-Entry-View': 'profile', 'X-Receipt-Stop': 'init-failed',
  });
  assert.deepEqual([...saved], [['rf1216:entry-start', '1000,1100,1075']]);
});

test('手機缺 timeOrigin 仍可計時，只有 204 回覆算送達，失敗不重送', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let ms = 0;
  for (const status of [204, 403, 200, 0]) {
    ms = 110;
    const send = t.mock.fn(async () => {
      if (!status) throw Error('offline');
      return new Response(null, { status });
    });
    const performance = { now: () => ms, timing: { navigationStart: status ? 5000 : 0 } };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { performance, fetch: send } });
    startEntryClock(false);
    ms = 200; markEntryClock('init');
    ms = 240; markEntryClock('read');
    ms = 770; markEntryClock('response');
    const reports: unknown[] = [];
    ms = 800; markEntryClock('paint', result => reports.push(result));
    markEntryClock('paint');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(send.mock.callCount(), 1);
    assert.deepEqual(reports, [{ total: 800, status }]);
  }
});

test('只接受八段整數相對時間，拒絕多餘內容、超時、非標準數字', () => {
  assert.equal(entryTimingSummary(sample), line);
  for (const invalid of ['', '[0,0,0,0,0,0,0,0]', '[1,2,3,4,5,6,7]', '[1,2,3,4,5,6,7,8,9]',
    ...['01', '-1', '0.5', '3e2', '30000', '"member"', 'null'].map(v => sample.replace('100', v)),
    sample + '\npath', sample + '\n', '{"id":"private"}']) {
    assert.equal(entryTimingSummary(invalid), null);
  }
});

test('僅指定 Preview 同源與有界純數字內容可記錄，無須登入查詢或原始資料', async t => {
  const log = t.mock.method(console, 'info', () => {});
  const env = process.env;
  t.after(() => { process.env = env; });
  const preview = { ...env, APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216' };
  const origin = 'https://offline.test';
  const send = (headers: Record<string, string> = { origin }, body = sample, suffix = '') =>
    POST(new Request(origin + endpoint + suffix, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body,
    }));
  for (const other of [{ APP_ENV: 'production' }, { VERCEL_ENV: 'production' }, { VERCEL_GIT_COMMIT_REF: 'other' }]) {
    process.env = { ...preview, ...other };
    assert.equal((await send()).status, 404);
  }
  process.env = preview;
  for (const headers of [{}, { origin: 'null' }, { origin: 'https://other.test' },
    { origin, 'sec-fetch-site': 'same-site' }, { origin, 'sec-fetch-site': 'cross-site' },
    { origin: 'https://other.test', 'sec-fetch-site': 'same-origin' }]) {
    assert.equal((await send(headers as Record<string, string>)).status, 403);
  }
  assert.equal((await send({ origin, 'content-type': 'text/plain' })).status, 400);
  assert.equal((await send({ origin, 'content-length': '1' })).status, 400);
  assert.equal((await send({ origin, 'content-length': '99999' })).status, 400);
  assert.equal((await send({ origin, 'content-encoding': 'gzip' })).status, 400);
  assert.equal((await send({ origin }, sample, '?private')).status, 400);
  assert.equal((await send({ origin }, '1'.repeat(1000))).status, 400);
  assert.equal((await send({ origin }, '["private"]')).status, 400);
  assert.equal(log.mock.callCount(), 0);
  assert.equal((await send({ origin, 'content-length': String(sample.length) })).status, 204);
  assert.equal((await send({ 'sec-fetch-site': 'same-origin', origin: 'null' })).status, 204);
  assert.equal((await send({ 'sec-fetch-site': 'same-origin' })).status, 204);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [[line], [line], [line]]);
  assert.equal((await send({origin,'x-receipt-stop':'customer'})).status,400);
  assert.equal((await send({origin,'x-receipt-stop':'init-timeout'},'[0,0,50,50,15000,0,0,0]')).status,204);
  assert.equal(log.mock.callCount(),4);
  assert.match(String(log.mock.calls[3].arguments[0]),/^rf1216-stop reason=init-timeout .*init=15000.*total=15100$/);
  for (const invalid of ['-2','0','01','101','0.5','2, 4','x','123456']) {
    assert.equal((await send({origin,'x-receipt-first-byte':invalid})).status,400);
  }
  assert.equal(log.mock.callCount(),4);
  assert.equal((await send({origin,'x-receipt-first-byte':'65'})).status,204);
  assert.equal(log.mock.calls[4].arguments[0],line + ' firstTtfb=65 firstAfterByte=35');
  for (const invalid of ['', 'receipt', 'Profile', 'profile, profile', 'other']) {
    assert.equal((await send({ origin, 'x-entry-view': invalid })).status, 400);
  }
  assert.equal(log.mock.callCount(), 5);
  const profile = { origin, 'x-entry-view': 'profile' };
  assert.equal((await send(profile)).status, 204);
  assert.equal(log.mock.calls[5].arguments[0], line.replace('rf1216-entry', 'rf1216-profile'));
  assert.equal((await send({ ...profile, 'x-receipt-stop': 'left' })).status, 204);
  assert.equal(log.mock.calls[6].arguments[0], line.replace('rf1216-entry', 'rf1216-profile-stop reason=left'));
});
