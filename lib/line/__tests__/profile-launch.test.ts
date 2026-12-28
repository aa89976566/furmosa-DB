import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { prepareProfile, profileEntry } from '../profile-launch';
import { previewReceiptLanding } from '../preview-receipt-landing';
import { testRefillId } from '../receipt-launch';

const { JSDOM } = createRequire(import.meta.url)('jsdom');
const base = 'https://test.invalid/liff/refill?';
const state = 'liff.state=' + encodeURIComponent('/?view=profile');
const env = { VERCEL_ENV:'preview', APP_ENV:'preview', VERCEL_GIT_COMMIT_REF:'codex/rf1216', LINE_LIFF_ID_REFILL:testRefillId };

test('only the isolated points redirect skips the full app, never payment, binding or login', async t => {
  const make = (q: string, headers = {}) => new Request(base + q, { headers });
  assert.equal(previewReceiptLanding(make(state),env),null);
  Object.assign(globalThis, { __RF_PROFILE_STARTER__: 'window.started = true;' });
  t.after(() => { Reflect.deleteProperty(globalThis, '__RF_PROFILE_STARTER__'); });
  for (const q of [state,'liff.state=?view=profile','liff.state=view%3Dprofile']) {
    const response = previewReceiptLanding(make(q),env)!;
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    const html = await response.text();
    assert.match(html,/data-profile-primary/);
    assert.doesNotMatch(html,/orderId|_next|idToken|\/api\/|liff.state|customerCode/);
  }
  for (const key of Object.keys(env)) assert.equal(previewReceiptLanding(make(state),{...env,[key]:'other'}),null);
  for (const header of ['rsc','next-router-prefetch','next-router-state-tree']) {
    assert.equal(previewReceiptLanding(make(state,{[header]:'1'}),env),null);
  }
  assert.equal(profileEntry(new URLSearchParams('view=profile')),'profile');
  assert.equal(previewReceiptLanding(make('view=profile'),env),null);
  for (const q of ['view=profile&view=profile','view=profile&mode=merchant-bind','view=profile&orderId=A',
      'view=profile&next=enter_code','view=profile&next=savings','view=profile&code=oauth',
      state+'&paid=1',state+'&'+state,state+'%26returnType%3Dresult','liff.state=https://other.invalid/?view=profile']) {
    assert.equal(profileEntry(new URLSearchParams(q)),null);
    assert.equal(previewReceiptLanding(make(q),env),null);
  }
});

function fixture(t: TestContext, query='view=profile', valid=true) {
  const dom = new JSDOM('', {url:base+query});
  const win = dom.window;
  Object.assign(globalThis, { window:win });
  const token = 'offline.' + btoa(JSON.stringify({exp: valid ? Date.now()/1000+120 : 0})) + '.test';
  const read = t.mock.method(globalThis, 'fetch', async (url: string, init:RequestInit) => {
    assert.equal(url,'/api/line/liff/me');
    assert.deepEqual(JSON.parse(String(init.body)),{idToken:token,includeRewards:false});
    assert.equal(init.cache,'no-store');
    return Response.json({dashboard:{registered:true,pointsBalance:2,totalPointsBalance:2}});
  });
  const init = t.mock.fn(async () => {});
  const sdk = {init, login() {}, logout() {}, isLoggedIn:()=>true, getIDToken:()=>token};
  t.after(() => { win.close(); Reflect.deleteProperty(globalThis,'window'); });
  return {win,read,sdk,token};
}

test('primary redirect leaves identity and member reads to LINE and the final document', async t => {
  const {read,sdk,win} = fixture(t,state);
  const warm = t.mock.fn(async (_url: string, _init: RequestInit) => { throw Error('offline'); });
  win.fetch = warm;
  const launch = prepareProfile({...sdk,init: () => new Promise<never>(()=>{})})!;
  assert.equal(launch.primary,true);
  const [url, options] = warm.mock.calls[0].arguments;
  assert.equal(url, '/api/line/liff/me');
  assert.deepEqual([options.method, options.credentials, options.referrerPolicy, options.body],
    ['HEAD', 'omit', 'no-referrer', undefined]);
  assert.equal(read.mock.callCount(),0);
  assert.ok(win.sessionStorage.getItem('rf1216:profile-start'));
});

test('a single fresh verified read can finish before hydration, consumed once for the current identity', async t => {
  const {read,sdk,token,win} = fixture(t);
  const launch = prepareProfile(sdk)!;
  assert.equal(read.mock.callCount(),0);
  assert.equal(await launch.ready,sdk);
  assert.equal(sdk.init.mock.callCount(),1);
  assert.equal(read.mock.callCount(),1);
  assert.equal(new Headers(read.mock.calls[0].arguments[1]?.headers).get('accept'), 'application/x-ndjson');
  const signal = new AbortController().signal;
  const result = await launch.take(token,signal);
  assert.equal((await result!.json()).dashboard.pointsBalance,2);
  assert.equal(launch.take(token,signal),undefined);
  assert.equal(read.mock.callCount(),1);
  assert.ok(!JSON.stringify(win.sessionStorage).includes(token));
  assert.equal(win.localStorage.length,0);
});

test('a late webview mount cannot silently issue another read after timeout', async t => {
  const {sdk,win,read,token} = fixture(t);
  let expire!: () => void;
  win.setTimeout = (cb: () => void) => { expire = cb; return 1; };
  const launch = prepareProfile(sdk)!;
  await launch.ready;
  delete win.__rf1216ProfileClock;
  expire();
  await assert.rejects(launch.take(token,new AbortController().signal)!, /逾時/);
  assert.equal(read.mock.callCount(),1);
  assert.equal(read.mock.calls[0].arguments[1]?.signal?.aborted,true);
});

test('do not reuse a dashboard on an account change', async t => {
  const {sdk,token} = fixture(t);
  const launch = prepareProfile(sdk)!;
  await launch.ready;
  const signal = new AbortController().signal;
  assert.equal(launch.take('another',signal),undefined);
  assert.equal(launch.take(token,signal),undefined);
});
test('expired login and a conflicting return never preload membership', async t => {
  const {sdk,read,win} = fixture(t,'view=profile',false);
  await prepareProfile(sdk)!.ready;
  assert.equal(read.mock.callCount(),0);
  win.history.replaceState(null,'','?view=profile&returnType=result');
  assert.equal(prepareProfile(sdk),undefined);
});
