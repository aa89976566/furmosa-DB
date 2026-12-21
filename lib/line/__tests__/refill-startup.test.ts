import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { prepareReceipt, receiptAsset, receiptEntryEnabled, testRefillId } from '../receipt-launch';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const path = '/liff/refill?orderId=A';
const env = { VERCEL_ENV: 'preview', APP_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216' };
const init = async (_: { liffId: string; withLoginOnExternalBrowser: boolean }) => {};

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
