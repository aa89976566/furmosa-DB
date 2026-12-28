import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { markEntryClock } from '../preview-entry-clock';
import { prepareReceipt, testRefillId } from '../receipt-launch';
import { refillReturn } from '../refill-return';

// Use the real React hook and a simulated LINE browser. Keep network and
// navigation local, including when the SDK rewrites a URL during init.
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const origin = 'https://refill.example.test';
const entry = '/liff/refill';
const order = entry + '?orderId=order-A';
const primary = entry + '?liff.state=' + encodeURIComponent('/?orderId=order-A');
const other = entry + '?orderId=order-B';
const unavailable = entry + '?returnType=back';
const dom = new JSDOM('<div id="root"></div>', { url: origin + entry });
const React = require('react');
const { document, sessionStorage, localStorage, location } = dom.window;
const nav = { href: '', origin, pathname: entry, search: '', replace: (_: string) => {} };
const browser = new Proxy(dom.window, {
  get: (win, prop) => prop === 'location' ? nav : Reflect.get(win, prop, win),
});
Object.assign(globalThis, { window: browser, document, sessionStorage, localStorage, location, React,
  IS_REACT_ACT_ENVIRONMENT: true, fetch: () => assert.fail('Unexpected network request') });
const { act } = React;
const { createRoot } = require('react-dom/client');

test('LINE 轉址接受直接或包在 state 的原單，重複或矛盾時回會員查單', () => {
  for (const raw of ['orderId=order-A', '?orderId=order-A', '/?orderId=order-A#section',
    encodeURIComponent('/?orderId=order-A'), encodeURIComponent('?orderId=order-A')]) {
    const result = refillReturn(new URLSearchParams({ 'liff.state': raw }));
    assert.equal(result.path, order);
  }
  for (const raw of ['orderId=A&orderId=A', 'orderId=A&liff.state=?orderId=B',
    'liff.state=?orderId=A&liff.state=?orderId=B', 'orderId=..%2FA', 'paid=1',
    'liff.state=?orderId=A%2526orderId%253DB', 'liff.state=?orderId=']) {
    assert.equal(refillReturn(new URLSearchParams(raw)).path, unavailable);
  }
  assert.equal(refillReturn(new URLSearchParams('storeId=A')).path, null);
});

async function load(t: TestContext, liffId = 'test-liff') {
  sessionStorage.clear();
  delete window.__rf1216EntryTimes;
  const liff = (await import('@line/liff')).default;
  const { useLiff } = await import('@/components/liff/use-liff');
  const redirects: string[] = [];
  let onInit: () => void = () => {};
  const navigate = (path: string) => {
    const url = new URL(path, origin);
    assert.equal(url.origin, origin);
    Object.assign(nav, { href: url.href, pathname: url.pathname, search: url.search });
    dom.reconfigure({ url: url.href });
  };
  nav.replace = (url: string) => { redirects.push(url); };
  t.mock.method(liff, 'init', async () => onInit());
  t.mock.method(liff, 'isLoggedIn', () => true);
  t.mock.method(liff, 'getIDToken', () => 'test.' + btoa(JSON.stringify({ exp: Date.now() / 1000 + 300 })) + '.test');
  const run = async (serverPath: string | undefined, browserPath: string, change?: () => void, refill: boolean | 'inline' = true) => {
    navigate(browserPath);
    redirects.length = 0;
    onInit = change ?? (() => {});
    const root = createRoot(document.getElementById('root'));
    let result!: ReturnType<typeof useLiff>;
    function Probe() {
      result = useLiff(liffId, serverPath, refill);
      return null;
    }
    await act(async () => { root.render(React.createElement(Probe)); });
    await act(async () => { root.unmount(); });
    return result;
  };
  return { run, navigate, redirects };
}

test('獨立 Preview 直接開啟時接住已在執行的初始化，不再跳轉或載入第二份 SDK', async t => {
  const { run, navigate, redirects } = await load(t, testRefillId);
  const direct = order + '&previewRun=010de420';
  navigate(direct);
  const sdk = (await import('@line/liff')).default;
  const launch = prepareReceipt(sdk);
  const takeReceiptLaunch = t.mock.fn(() => launch);
  Object.assign(window, { __rf1216Boot: { takeReceiptLaunch } });
  t.after(() => { Reflect.deleteProperty(window, '__rf1216Boot'); });
  const result = await run(order, direct, () => assert.fail('second init'), 'inline');
  assert.equal(result.state, 'ready');
  assert.equal(takeReceiptLaunch.mock.callCount(), 1);
  assert.equal('__rf1216Boot' in window, false);
  assert.deepEqual(redirects, []);
  assert.equal(window.__rf1216EntryTimes?.length, 6);
  assert.equal(window.__rf1216EntryTimes?.[0], window.__rf1216EntryTimes?.[2]);
});

test('獨立 Preview 會員按鈕共用提早開始的登入與查詢，SDK 移除參數後不再載入整頁', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { run, navigate, redirects } = await load(t, testRefillId);
  const { prepareProfile } = await import('../profile-launch');
  const target = entry + '?view=profile';
  navigate(target);
  const sdk = (await import('@line/liff')).default;
  const read = t.mock.method(globalThis, 'fetch', async () => Response.json({dashboard:{registered:true}}));
  const boot = prepareProfile(sdk)!;
  window.__rf1216ProfileBoot = boot;
  t.after(() => {
    delete window.__rf1216ProfileBoot;
    delete window.__rf1216ProfileClock;
    delete window.__rf1216EntryTimes;
  });
  await boot.ready;
  const result = await run(target, entry, () => assert.fail('second init'), false);
  assert.equal(result.state, 'ready');
  assert.deepEqual(redirects, []);
  assert.equal(read.mock.callCount(),1);
  assert.ok(await boot.take(result.idToken!, new AbortController().signal));
});

test('LINE 初始化後才出現的訂單必須先回原單，不掛載一般預購', async t => {
  const { run, navigate, redirects } = await load(t);
  const first = await run(entry, entry, () => navigate(order));
  assert.deepEqual(redirects, [origin + order]);
  assert.notEqual(first.state, 'ready');
  assert.equal((await run(order, order)).state, 'ready');
  assert.deepEqual(redirects, []);
});

test('獨立 Preview 無預載腳本時，初始化後才出現及暫存還原的原單各回報一次', async t => {
  const { run, navigate } = await load(t, testRefillId);
  let ms = 100;
  t.mock.method(window.performance, 'now', () => ++ms);
  const send = t.mock.fn(async () => new Response(null, { status: 204 }));
  window.fetch = send;
  t.after(() => { Reflect.deleteProperty(window, 'fetch'); });
  const finish = () => {
    markEntryClock('read');
    markEntryClock('response');
    markEntryClock('paint');
    markEntryClock('paint');
  };
  const late = await run(entry, entry, () => navigate(order), 'inline');
  assert.equal(late.resumedOrderId, 'order-A');
  assert.equal(window.__rf1216EntryTimes?.length, 6);
  finish();
  assert.equal(send.mock.callCount(), 1);

  await run(order, primary, () => { throw Error('Fetch is aborted'); }, 'inline');
  const resumed = await run(entry, entry, undefined, 'inline');
  assert.equal(resumed.resumedOrderId, 'order-A');
  assert.equal(window.__rf1216EntryTimes?.length, 6);
  finish();
  assert.equal(send.mock.callCount(), 2);

  await run(entry, entry, undefined, 'inline');
  assert.equal(window.__rf1216EntryTimes, undefined);
  finish();
  await run(order, order, undefined, true);
  finish();
  assert.equal(send.mock.callCount(), 2);
});

test('獨立 Preview 直接接住初始化後的原單，矛盾編號不能略過檢查', async t => {
  const { run, navigate, redirects } = await load(t);
  const current = await run(entry, entry, () => navigate(order), 'inline');
  assert.equal(current.state, 'ready');
  assert.equal(current.resumedOrderId, 'order-A');
  assert.deepEqual(redirects, []);
  current.retry();
  assert.deepEqual(redirects, [origin + order]);
  const conflict = await run(entry, primary, () => navigate(other), 'inline');
  assert.notEqual(conflict.state, 'ready');
  assert.equal(conflict.resumedOrderId, undefined);
  assert.deepEqual(redirects, [origin + unavailable]);
  await run(order, primary, () => { throw Error('Fetch is aborted'); }, 'inline');
  const resumed = await run(entry, entry, undefined, 'inline');
  assert.equal(resumed.resumedOrderId, 'order-A');
  assert.deepEqual(redirects, []);
  assert.equal((await run(entry, entry, undefined, 'inline')).resumedOrderId, undefined);
});

test('登入轉址前已保存會員子頁，SDK 只初始化一次', async t => {
  const { run, redirects } = await load(t);
  const target = entry + '?view=profile&next=enter_code';
  const paths: (string | null)[] = [];
  const state = await run(target, target, () => {
    paths.push(sessionStorage.getItem('furmosa:liff-reconnect-path'));
  }, false);
  assert.equal(state.state, 'ready');
  assert.deepEqual(paths, [target]);
  assert.deepEqual(redirects, []);
});

test('無訂單的獎勵入口不重播 LINE 已清除的授權參數', async t => {
  const { run, navigate, redirects } = await load(t);
  const rewards = '/liff/rewards';
  const state = await run(undefined, rewards + '?code=single-use&state=X', () => navigate(rewards), false);
  assert.equal(state.state, 'ready');
  assert.deepEqual(redirects, []);
});

test('SDK 清掉網址參數時，已取得正確原單的頁面不重複導向', async t => {
  const { run, navigate, redirects } = await load(t);
  const state = await run(order, order, () => navigate(entry));
  assert.equal(state.state, 'ready');
  assert.deepEqual(redirects, []);
  state.retry();
  assert.deepEqual(redirects, [origin + order]);
});

test('初始化中才出現的會員入口與新訂單高於暫存原單', async t => {
  const { run, navigate, redirects } = await load(t);
  for (const target of [entry + '?view=profile&next=enter_code', other]) {
    await run(order, primary, () => { throw Error('Load failed'); });
    const state = await run(entry, entry, () => navigate(target));
    assert.notEqual(state.state, 'ready');
    assert.deepEqual(redirects, [origin + target]);
  }
});

test('首次 LIFF 轉址後即使第二次沒有 code 也只恢復該筆一次', async t => {
  const { run, redirects } = await load(t);
  const leave = () => { throw new DOMException('Fetch is aborted', 'AbortError'); };
  const failed = await run(order, primary, leave);
  assert.equal(failed.state, 'error');
  assert.match(failed.error ?? '', /連線|中斷/);
  assert.doesNotMatch(failed.error ?? '', /fetch|abort/i);
  const second = await run(entry, entry);
  assert.notEqual(second.state, 'ready');
  assert.deepEqual(redirects, [origin + order]);
  assert.equal((await run(order, order)).state, 'ready');
  assert.equal((await run(entry, entry)).state, 'ready');
  assert.deepEqual(redirects, []);
});

test('新訂單優先，重連不帶 OAuth 參數，矛盾編號不得查其他單', async t => {
  const { run, navigate, redirects } = await load(t);
  const timeout = () => { throw new DOMException('Fetch is aborted', 'TimeoutError'); };
  const failed = await run(entry, primary, timeout);
  failed.retry();
  assert.deepEqual(redirects, [origin + order]);
  assert.equal((await run(other, other)).state, 'ready');
  assert.deepEqual(redirects, []);
  const conflict = await run(order, primary, () => navigate(other));
  assert.notEqual(conflict.state, 'ready');
  assert.deepEqual(redirects, [origin + unavailable]);
  await run(order, primary, timeout);
  await run(entry, entry + '?code=single-use', () => navigate(entry));
  assert.deepEqual(redirects, [origin + order]);
});

test('逾時的未完成轉址不影響下次一般預購', async t => {
  const { run, redirects } = await load(t);
  const now = Date.now();
  await run(order, primary, () => { throw Error('Load failed'); });
  t.mock.method(Date, 'now', () => now + 600_000);
  assert.equal((await run(entry, entry)).state, 'ready');
  assert.deepEqual(redirects, []);
});

test('直接指定預購店家或切換應用不會沿用上一筆手機查單', async t => {
  const { run, redirects } = await load(t);
  const stop = () => { throw Error('Load failed'); };
  await run(order, primary, stop);
  const store = entry + '?storeId=store-A';
  assert.equal((await run(store, store)).state, 'ready');
  assert.deepEqual(redirects, []);
  await run(order, primary, stop);
  sessionStorage.setItem('furmosa:liff-pending-refill', JSON.stringify({
    liffId: 'other-app', primary: true, at: Date.now(),
  }));
  assert.equal((await run(entry, entry)).state, 'ready');
  assert.deepEqual(redirects, []);
});
