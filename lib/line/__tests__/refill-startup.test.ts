import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { prepareReceipt, receiptAsset, receiptEntryEnabled, testRefillId, directReceipt } from '../receipt-launch';
import { previewReceiptLanding } from '../preview-receipt-landing';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const path = '/liff/refill?orderId=A';
const env = { VERCEL_ENV: 'preview', APP_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216' };
const init = async (_: { liffId: string; withLoginOnExternalBrowser: boolean }) => {};

test('only the plain first LINE receipt redirect skips full app hydration', async () => {
  const configured = { ...env, LINE_LIFF_ID_REFILL: testRefillId };
  const make = (q = 'liff.state=%2F%3ForderId%3DA', headers: Record<string, string> = {}, method = 'GET') =>
    new Request('https://test.invalid/liff/refill?' + q, { method, headers });
  const input = make();
  const response = previewReceiptLanding(input, configured)!;
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.ok(response.headers.get('link')?.includes(receiptAsset));
  const html = await response.text();
  assert.equal((html.match(/<script /g) ?? []).length, 1);
  assert.ok(html.includes('src="' + receiptAsset + '"'));
  assert.ok(html.includes('href="/liff/refill?orderId=A"'));
  assert.doesNotMatch(html, /_next|idToken|\/api\/refill|\/payment|已領取/);
  assert.equal(new URL(input.url).searchParams.get('liff.state'), '/?orderId=A');
  const round = 'liff.state=%2F%3ForderId%3DA%26previewRun%3D';
  const tagged = previewReceiptLanding(make(round + 'f1760004'), configured)!;
  assert.equal(tagged.status, 200);
  const taggedHtml = await tagged.text();
  assert.ok(taggedHtml.includes('href="/liff/refill?orderId=A"'));
  assert.ok(taggedHtml.includes('data-refill-primary="f1760004"'));
  assert.doesNotMatch(taggedHtml, /_next|idToken|\/api\/refill|\/payment|已領取/);
  const { primaryReceiptTarget } = await import('../receipt-launch');
  const state = new URLSearchParams(round + 'f1760004');
  const taggedTarget = path + '&previewRun=f1760004';
  assert.equal(primaryReceiptTarget(path,state,'f1760004'),taggedTarget);
  assert.equal(primaryReceiptTarget(path,new URLSearchParams('orderId=A'),'f1760004'),taggedTarget);
  assert.equal(primaryReceiptTarget(path,state,'bad'),path);
  assert.equal(primaryReceiptTarget(path,state,undefined),path);
  assert.equal(primaryReceiptTarget(path,new URLSearchParams('orderId=B'),'f1760004'),'/liff/refill?returnType=back');
  assert.equal(primaryReceiptTarget(path,new URLSearchParams('orderId=A&paid=1'),'f1760004'),path);
  for (const val of ['abc', 'ZZZZZZZZ', 'f1760004%26paid%3D1', '12345678%26orderId%3DB']) {
    assert.equal(previewReceiptLanding(make(round + val), configured), null);
  }
  for (const q of ['orderId=A', 'liff.state=?orderId=A&orderId=B', 'liff.state=?orderId=A&code=x',
    'liff.state=?view=profile', 'liff.state=%3ForderId%3DA%26paid%3D1', 'liff.state=?orderId=A&liff.state=?orderId=B',
    'liff.state=?orderId=A%22', 'liff.state=https://other.invalid/?orderId=A', 'liff.state=?orderId=..%2FA']) {
    assert.equal(previewReceiptLanding(make(q), configured), null);
  }
  for (const [k,v] of [['RSC','1'],['Sec-Purpose','prefetch'],['sec-fetch-dest','empty'],['Next-Router-Prefetch','1']]) {
    assert.equal(previewReceiptLanding(make(undefined, { [k]:v }), configured), null);
  }
  assert.equal(previewReceiptLanding(make(undefined, {}, 'POST'), configured), null);
  for (const change of [{ VERCEL_ENV:'production' },{ APP_ENV:'production' },{ VERCEL_GIT_COMMIT_REF:'other' },{ LINE_LIFF_ID_REFILL:'other' }]) {
    assert.equal(previewReceiptLanding(make(), { ...configured, ...change }), null);
  }
});

test('新版卡片的第一頁只執行一次內嵌啟動，無額外下載，舊連結仍走原流程', async t => {
  const configured = { ...env, LINE_LIFF_ID_REFILL: testRefillId };
  const primary = (extra = '') => new Request('https://test.example/liff/refill?liff.state=' +
    encodeURIComponent('/?orderId=A' + extra));
  const tagged = primary('&previewRun=f1760004');
  Object.assign(globalThis, { __RF_EDGE_STARTER__: 'window.started = (window.started || 0) + 1;' });
  t.after(() => { Reflect.deleteProperty(globalThis, '__RF_EDGE_STARTER__'); });
  const response = previewReceiptLanding(tagged, configured)!;
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('link')!, /api\.line\.me.*preconnect/);
  assert.doesNotMatch(response.headers.get('link')!, /preload|\.js/);
  const html = await response.text();
  assert.doesNotMatch(html, /_next|receipt-rf1216|data-receipt-document|已領取/);
  const dom = new JSDOM(html, { url: tagged.url, runScripts: 'dangerously' });
  t.after(() => dom.window.close());
  const { document } = dom.window;
  assert.equal(document.scripts.length, 1);
  assert.equal(document.scripts[0].src, '');
  assert.equal(document.scripts[0].dataset.refillPrimary, 'f1760004');
  assert.equal(dom.window.started, 1);
  assert.equal(document.querySelector('a').getAttribute('href'), path);
  const plain = previewReceiptLanding(primary(), configured)!;
  assert.ok(plain.headers.get('link')?.includes(receiptAsset));
  assert.ok((await plain.text()).includes('src="' + receiptAsset + '"'));
  assert.equal(previewReceiptLanding(primary('&previewRun=f1760004&paid=1'), configured), null);
  assert.equal(previewReceiptLanding(tagged, { ...configured, VERCEL_ENV: 'production' }), null);
});

test('獨立首段頁即使在原地完成初始化，仍保留轉址前的起點', async t => {
  const dom = new JSDOM('<script data-refill-primary></script>', {
    url: 'https://test.example/liff/refill?liff.state=%2F%3ForderId%3DA%26previewRun%3Df1760004',
  });
  Object.assign(globalThis, { window: dom.window });
  t.after(() => { dom.window.close(); Reflect.deleteProperty(globalThis, 'window'); });
  const first = prepareReceipt({ init })!;
  await first.ready;
  assert.equal(first.path, path);
  assert.ok(window.sessionStorage.getItem('rf1216:entry-start'));
  window.history.replaceState(null, '', path);
  await prepareReceipt({ init })!.ready;
  assert.equal(window.sessionStorage.getItem('rf1216:entry-start'), null);
  assert.equal(window.__rf1216EntryTimes?.length, 6);
});

test('單頁啟動只接受明確的原單與測試輪次，正常轉址、登入及付款仍由原流程處理', () => {
  const direct = 'orderId=A&previewRun=0123abcd';
  assert.equal(directReceipt(new URLSearchParams(direct)), true);
  for (const q of ['', 'orderId=A', 'orderId=..%2FB&previewRun=0123abcd', 'previewRun=0123abcd',
    'orderId=A&previewRun=123', ...['paid=1','returnType=result','liff.state=','liff.state=?orderId=B',
      'view=profile','storeId=x','orderId=A','code=test','previewRun=12345678'].map(q => direct + '&' + q)]) {
    assert.equal(directReceipt(new URLSearchParams(q)), false);
  }
});

test('only the independent test LIFF gets the first-screen script', () => {
  assert.equal(receiptEntryEnabled(env, testRefillId), true);
  assert.equal(receiptEntryEnabled(env, 'other'), false);
  for (const change of [{ VERCEL_ENV: 'production' }, { APP_ENV: 'production' }, { VERCEL_GIT_COMMIT_REF: 'other' }]) {
    assert.equal(receiptEntryEnabled({ ...env, ...change }, testRefillId), false);
  }
  assert.match(receiptAsset, /^\/liff\/receipt-[a-zA-Z0-9-]+\.js$/);
});

test('only canonical receipt entries initialize early and keep their return path before redirect', async t => {
  const dom = new JSDOM('', { url: 'https://test.example/liff/refill' });
  Object.assign(globalThis, { window: dom.window });
  t.after(() => { dom.window.close(); Reflect.deleteProperty(globalThis, 'window'); });
  const sdk = { init: t.mock.fn(init) };
  for (const url of ['/liff/refill', '/liff/register?orderId=A', '/liff/refill?view=profile',
    path + '&orderId=A', path + '&liff.state=/?orderId=B', '/liff/refill?orderId=..%2FA']) {
    dom.window.history.replaceState(null, '', url);
    assert.equal(prepareReceipt(sdk), null);
  }
  assert.equal(sdk.init.mock.callCount(), 0);
  for (const url of ['/liff/refill?liff.state=' + encodeURIComponent('/?orderId=A'), path, '/liff/refill/?orderId=A']) {
    dom.window.history.replaceState(null, '', url);
    const launch = prepareReceipt(sdk)!;
    assert.equal(launch.path, path);
    assert.equal(launch.primary, url.includes('liff.state'));
    assert.equal(dom.window.sessionStorage.getItem('furmosa:liff-reconnect-path'), path);
    assert.equal(dom.window.location.pathname + dom.window.location.search, url);
    assert.equal(await launch.ready, sdk);
  }
  assert.equal(sdk.init.mock.callCount(), 3);
  assert.deepEqual(sdk.init.mock.calls[0].arguments[0], { liffId: testRefillId, withLoginOnExternalBrowser: true });
  const failure = prepareReceipt({ init: async () => { throw new Error('test failure'); } });
  await assert.rejects(failure!.ready, /test failure/);
});
