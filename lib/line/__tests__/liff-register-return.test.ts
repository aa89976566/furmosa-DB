import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';
import { memberEntries, memberEntry } from '../../../app/liff/register/member-return';
import { memberRewardProgress } from '../member-dashboard';

// Exercise the real LIFF components with synthetic members. No SDK login, chat messages or database.
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<div id="root"></div>', { url: 'https://member.example.test/liff/register' });
const React = require('react');
const { act } = React;
let params = new URLSearchParams();
let reconnectPath: string;
const redirects: string[] = [];
const testWindow = Object.create(dom.window);
Object.defineProperty(testWindow, 'location', { value: { replace: (path: string) => redirects.push(path) } });
Object.assign(globalThis, { window: testWindow, document: dom.window.document, FormData: dom.window.FormData, React, IS_REACT_ACT_ENVIRONMENT: true });
const { createRoot } = require('react-dom/client');
const internal = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
const originalLoad = internal._load.bind(Module);
let registeredElsewhere = false;
let registrationInput: Record<string, unknown> | null = null;
const followups: string[] = [];
internal._load = (request, ...rest) => {
  if (request === 'next/navigation') return { useSearchParams: () => params };
  if (request === 'next/image') return () => null;
  if (request === '@/lib/line/liff-config') return { isLiffConfigured: () => false };
  if (request === '@/lib/stores/signup-stores') return { isSignupStoreId: async () => true };
  if (request === '@/lib/line/liff-customer') return {
    registerOrUpdateLineCustomer: async (input: Record<string, unknown>) => {
      registrationInput = input;
      return { isNew: !registeredElsewhere, lineUserId: 'offline' };
    },
  };
  if (request === '@/lib/refill/line-session') return {
    REFILL_LINE_SESSION_COOKIE: 'synthetic', createRefillLineSession: () => 'offline', refillLineSessionCookieOptions: () => ({}),
  };
  if (request === '@/lib/line/defer') return { runAfterReply: () => {} };
  if (request === '@/lib/line/flex-menu') return { buildMainMenuMessages: () => 'welcome' };
  if (request === '@/lib/line/flex-hubs') return { buildEnterCodePromptMessages: () => 'prompt' };
  if (request === '@/lib/line/push') return {
    pushLineMessages: async (_id: string, value: string) => { followups.push(value); return { ok: true }; },
  };
  if (request === '@line/liff') return { isInClient: () => false, isLoggedIn: () => false };
  if (request === '@/components/liff/liff-shell') return {
    LiffShell: (props: { reconnectPath: string; children: (ctx: { idToken: string }) => unknown }) => {
      reconnectPath = props.reconnectPath;
      return props.children({ idToken: 'offline' });
    },
  };
  return originalLoad(request, ...rest);
};
const { LiffRegisterClient } = require('../../../app/liff/register/register-client');
const { LiffProfileClient } = require('../../../app/liff/profile/profile-client');
const { LiffRefillClient } = require('../../../app/liff/refill/refill-client');
const { POST } = require('../../../app/api/line/liff/register/route');
const registerPage = require('../../../app/liff/register/page').default;
internal._load = originalLoad;

const guest = { registered: false };
const member = {
  registered: true, name: '合成會員', customerCode: 'test-001', storeName: '甲店', hasStoreBinding: true,
  storeUnavailable: false, petAgeYears: null, pointsBalance: 7, jarsDeposited: 7, rewardsRedeemed: 0,
  rewardProgress: { label: '還差 3 點', remaining: 3, target: 10, canRedeem: false },
  recentPreorders: [{ id: 'my-order', storeName: '甲店', createdAt: '2026-01-01', status: 'completed', totalAmount: 129 }],
  availableCoupons: [{ couponCode: 'example-coupon', storeName: '甲店', discountAmount: 200, expiresAt: '2027-01-01' }],
  recentCodes: [],
};
const unbound = { ...member, hasStoreBinding: false, storeName: null };
const stores = [{ name: '甲店', slug: 'a' }];
const visible = () => document.body.textContent ?? '';
const pathParams = (path: string) => new URL(path, 'https://member.example.test').searchParams;

async function fixture(t: TestContext, path: string, dashboard: unknown, options: {
  status?: number; expired?: boolean; disconnected?: boolean; noStores?: boolean; existing?: boolean;
} = {}) {
  const calls: string[] = [];
  const writes: Record<string, unknown>[] = [];
  redirects.length = 0;
  params = pathParams(path);
  const root = createRoot(document.querySelector('#root'));
  t.after(async () => { await act(async () => root.unmount()); });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url);
    if (url === '/api/line/liff/me') {
      if (calls.length > 1) return Response.json({ dashboard: member });
      return Response.json({ dashboard }, { status: options.status ?? 200 });
    }
    assert.ok(['/api/line/liff/register', '/api/line/liff/store'].includes(url));
    writes.push(JSON.parse(String(init.body)));
    if (options.expired) return Response.json({ error: 'IdToken expired.' }, { status: 401 });
    if (options.disconnected) throw Error('offline');
    return Response.json({ ok: true, isNew: !options.existing });
  });
  const component = path.startsWith('/liff/register') ? LiffRegisterClient : LiffProfileClient;
  await act(async () => root.render(React.createElement(component, { liffId: 'offline', stores: options.noStores ? [] : stores })));
  const submitTwice = async () => {
    const form = document.querySelector('form')!;
    const name = form.querySelector('input[name=name]') as HTMLInputElement | null;
    if (name) name.value = '合成會員';
    form.querySelector('select')!.value = 'a';
    await act(async () => {
      for (let i = 0; i < 2; i++) form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
  };
  return { calls, writes, submitTwice };
}

for (const [intent, target] of Object.entries(memberEntries)) {
  test('LIFF ' + intent + ' rechecks the verified link without a registration or store write', async t => {
    const flow = await fixture(t, target.registration + '&serial=12345678', guest);
    const help = document.querySelector('details')!;
    assert.match(help.textContent!, /連結既有會員.*客服確認後重新查詢/);
    assert.doesNotMatch(help.textContent!, /12345678/);
    const recheck = help.querySelector('button')!;
    assert.equal(recheck.type, 'button');
    await act(async () => recheck.click());
    assert.deepEqual(flow.calls, ['/api/line/liff/me', '/api/line/liff/me']);
    assert.deepEqual(flow.writes, []);
    assert.deepEqual(redirects, [target.path]);
  });
  test('LIFF ' + intent + ' retains only its known intent through the initial LINE redirect', () => {
    const nested = new URLSearchParams({ 'liff.state': target.registration + '&serial=12345678' });
    assert.equal(memberEntry(nested), intent);
    assert.ok(!target.path.includes('12345678'));
  });
  for (const [state, dashboard] of [['visitor', guest], ['missing', unbound], ['bound', member]] as const) {
    test('LIFF ' + intent + ' resumes ' + state + ' once without replaying personal fields or serials', async t => {
      const flow = await fixture(t, target.registration + '&serial=12345678', dashboard);
      assert.equal(reconnectPath, target.registration);
      assert.equal(visible().includes('連結既有會員'), state === 'visitor');
      assert.equal(visible().includes('補上取貨店家'), state === 'missing');
      if (state === 'bound') {
        assert.equal(document.querySelector('form'), null);
        assert.equal(flow.writes.length, 0);
      } else {
        assert.equal(!!document.querySelector('[name=name]'), state === 'visitor');
        assert.equal(document.querySelectorAll('form').length, 1);
        await flow.submitTwice();
        assert.equal(flow.writes.length, 1);
        assert.deepEqual(flow.calls, ['/api/line/liff/me', state === 'visitor' ? '/api/line/liff/register' : '/api/line/liff/store']);
        assert.equal(JSON.stringify(flow.writes).includes('12345678'), false);
        if (state === 'visitor') assert.equal(flow.writes[0].next, intent);
        else assert.deepEqual(flow.writes[0], { idToken: 'offline', signupStore: 'a' });
      }
      assert.deepEqual(redirects, [target.path]);
    });
  }
}

test('return targets are limited to the four supported member destinations', () => {
  for (const value of ['https://unrelated.example.test', '/liff/register', '/liff/refill?orderId=other', '/liff/refill/../../']) {
    assert.equal(memberEntry(new URLSearchParams({ return: value })), null);
  }
  assert.equal(memberEntry(new URLSearchParams('next=12345678')), null);
});
test('a failed or incomplete membership read only allows retry and cannot start registration', async t => {
  const flow = await fixture(t, '/liff/register', { registered: true });
  assert.equal(document.querySelector('form'), null);
  assert.match(visible(), /重新讀取會員資料/);
  await act(async () => document.querySelector('button')!.click());
  assert.match(visible(), /我的會員資料/);
  assert.deepEqual(flow.calls, ['/api/line/liff/me', '/api/line/liff/me']);
});
test('a lookup failure cannot show the registration link on the points page', async t => {
  await fixture(t, memberEntries.savings.path, guest, { status: 500 });
  assert.match(visible(), /重新讀取會員資料/);
  assert.equal(document.querySelector('a'), null);
});
test('a guest can link a member from the points page without starting registration', async t => {
  const flow = await fixture(t, memberEntries.savings.path, guest);
  assert.match(visible(), /連結既有會員 點數/);
  await act(async () => document.querySelector<HTMLButtonElement>('details button')!.click());
  assert.match(visible(), /7點.*還差 3 點.*example-coupon/);
  assert.doesNotMatch(visible(), /全部點數/);
  assert.doesNotMatch(visible(), /連結既有會員|補上取貨店家|先去註冊/);
  assert.deepEqual(flow.calls, ['/api/line/liff/me', '/api/line/liff/me']);
  assert.deepEqual(flow.writes, []);
});
for (const code of ['NOT_REGISTERED', 'STORE_NOT_BOUND', 'STORE_NOT_READY']) {
  test('refill offers only the relevant membership actions for ' + code, async t => {
    redirects.length = 0;
    const root = createRoot(document.querySelector('#root'));
    t.after(async () => { await act(async () => root.unmount()); });
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      calls.push(url);
      assert.equal(url, '/api/refill/eligibility');
      return Response.json({ code, error: '請聯絡匠寵' }, { status: code === 'NOT_REGISTERED' ? 404 : 409 });
    });
    await act(async () => root.render(React.createElement(LiffRefillClient, {
      liffId: 'offline', reconnectPath: '/liff/refill', missingOrder: false, orderId: null, paymentAvailable: false,
    })));
    assert.equal(visible().includes('連結既有會員 預購'), code === 'NOT_REGISTERED');
    assert.equal(visible().includes('補上取貨店家'), code === 'STORE_NOT_BOUND');
    assert.equal(!!document.querySelector(`a[href="${memberEntries.refill.registration}"]`), code !== 'STORE_NOT_READY');
    if (code === 'NOT_REGISTERED') {
      await act(async () => document.querySelector<HTMLButtonElement>('details button')!.click());
      assert.deepEqual(redirects, [memberEntries.refill.path]);
    } else if (code === 'STORE_NOT_READY') {
      assert.match(visible(), /請聯絡匠寵/);
    }
    assert.deepEqual(calls, ['/api/refill/eligibility']);
  });
}
test('an empty store list only allows reloading the canonical entry', async t => {
  await fixture(t, memberEntries.savings.registration, unbound, { noStores: true });
  assert.equal(document.querySelector('form'), null);
  await act(async () => document.querySelector('button')!.click());
  assert.deepEqual(redirects, [memberEntries.savings.registration]);
});
for (const initial of [guest, unbound]) {
  test('expired LINE login preserves intent without resubmitting ' + (initial.registered ? 'store' : 'registration'), async t => {
    const flow = await fixture(t, memberEntries.enter_code.registration, initial, { expired: true });
    await flow.submitTwice();
    assert.equal(reconnectPath, memberEntries.enter_code.registration);
    assert.match(visible(), /重新連線 LINE/);
    assert.doesNotMatch(visible(), /IdToken|12345678/);
    assert.equal(document.querySelector('form'), null);
    assert.equal(flow.writes.length, 1);
    assert.deepEqual(redirects, []);
  });
}
test('interrupted binding checks membership again without writing twice', async t => {
  const flow = await fixture(t, memberEntries.refill.registration, unbound, { disconnected: true });
  await flow.submitTwice();
  assert.deepEqual(flow.calls, ['/api/line/liff/me', '/api/line/liff/store', '/api/line/liff/me']);
  assert.deepEqual(redirects, ['/liff/refill']);
});
test('serial continuation only explains where to enter the serial', async t => {
  const flow = await fixture(t, memberEntries.enter_code.path, member);
  assert.match(visible(), /LINE 聊天室輸入新罐罐底的 8 位序號/);
  assert.equal(document.querySelector('form'), null);
  assert.deepEqual(flow.calls, ['/api/line/liff/me']);
});
test('已領取後查看點數，慢速回應仍顯示原會員，沒有重試或要求再次付款', async t => {
  const root = createRoot(document.querySelector('#root'));
  params = pathParams(memberEntries.profile.path);
  t.after(async () => { await act(async () => root.unmount()); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  let signal: AbortSignal | undefined;
  let includeRewards: unknown;
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    calls.push(url);
    signal = init.signal ?? undefined;
    includeRewards = JSON.parse(String(init.body)).includeRewards;
    return pending;
  });
  await act(async () => root.render(React.createElement(LiffProfileClient, { liffId: 'offline' })));
  await act(async () => { t.mock.timers.tick(16_000); });
  assert.match(visible(), /正在讀取會員資料/);
  assert.equal(signal?.aborted, false);
  assert.equal(includeRewards, false);
  await act(async () => { resolve(Response.json({ dashboard: member })); });
  await act(async () => { t.mock.timers.tick(30_000); });
  assert.match(visible(), /test-001/);
  assert.doesNotMatch(visible(), /正在讀取會員資料|重新讀取會員資料|前往綠界付款/);
  assert.deepEqual(calls, ['/api/line/liff/me']);
});

test('查點數無回應會停止，只提供手動重讀，不會自動重送', async t => {
  const root = createRoot(document.querySelector('#root'));
  params = pathParams(memberEntries.profile.path);
  t.after(async () => { await act(async () => root.unmount()); });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    calls.push(url);
    if (calls.length > 1) return Promise.resolve(Response.json({ dashboard: member }));
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('timeout')), { once: true });
    });
  });
  await act(async () => root.render(React.createElement(LiffProfileClient, { liffId: 'offline' })));
  await act(async () => { t.mock.timers.tick(4_000); });
  assert.match(visible(), /不用重新整理/);
  await act(async () => { t.mock.timers.tick(26_000); });
  assert.match(visible(), /重新讀取會員資料/);
  assert.deepEqual(calls, ['/api/line/liff/me']);
  await act(async () => { document.querySelector('button')!.click(); });
  assert.match(visible(), /test-001/);
  assert.deepEqual(calls, ['/api/line/liff/me', '/api/line/liff/me']);
});

test('points continuation displays actual balance and coupon instead of opening a preorder', async t => {
  const flow = await fixture(t, memberEntries.savings.path, member);
  assert.match(visible(), /7點.*還差 3 點.*example-coupon/);
  assert.doesNotMatch(visible(), /線上預購|輸入的序號/);
  assert.deepEqual(flow.calls, ['/api/line/liff/me']);
});
test('本店距離兌換還差 3 點，保留其餘店家的歷史點數及原有券', async t => {
  const flow = await fixture(t, memberEntries.savings.path, { ...member, totalPointsBalance: 17 });
  assert.match(visible(), /本店罐罐點數.*7點.*還差 3 點.*全部點數：17 點（各店分開計算）.*example-coupon/);
  assert.doesNotMatch(visible(), /目前可兌|兌換後下張/);
  assert.deepEqual(flow.calls, ['/api/line/liff/me']);
});
test('查看我的點數時，本店與全部餘額相同也顯示兩者和本店兌換進度', async t => {
  const flow = await fixture(t, memberEntries.profile.path, {
    ...member, pointsBalance: 2, totalPointsBalance: 2, rewardProgress: memberRewardProgress(2),
  });
  assert.match(visible(), /本店罐罐點數2點再 8 點可兌換 NT\$200 店家折價券.*全部點數：2 點（各店分開計算）/);
  assert.deepEqual(flow.calls, ['/api/line/liff/me']);
});
for (const mode of ['complete', 'truncated', 'mismatch'] as const) {
  test('會員頁先顯示點數，歷史資料延遲與斷線不會自動重查 ' + mode, async t => {
    let pipe!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { pipe = controller; } });
    const send = (record: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(record) + '\n');
      const cut = bytes.findIndex(v => v >= 128) + 1;
      pipe.enqueue(bytes.slice(0,cut));
      pipe.enqueue(bytes.slice(cut));
    };
    const take = t.mock.fn(async () => new Response(stream, { headers:{'content-type':'application/x-ndjson; charset=utf-8'} }));
    Object.assign(window, { __rf1216ProfileBoot: {primary:false, take} });
    t.after(() => { delete window.__rf1216ProfileBoot; });
    const flow = await fixture(t,memberEntries.profile.path,member);
    const balance = {storeName: member.storeName, pointsBalance:2, totalPointsBalance:2};
    await act(async () => { send({balance}); });
    assert.match(visible(), /本店罐罐點數2點再 8 點可兌換 NT\$200 店家折價券.*全部點數：2 點.*甲店/);
    assert.doesNotMatch(visible(), /線上預購|example-coupon|會員編號|重新讀取/);
    await act(async () => {
      if (mode !== 'truncated') send({ dashboard:{ ...member,...balance,rewardProgress:memberRewardProgress(2),
        storeName:mode === 'mismatch' ? '乙店' : balance.storeName } });
      pipe.close();
    });
    if (mode === 'complete') {
      assert.match(visible(), /本店罐罐點數2點.*會員編號.*example-coupon/);
      assert.equal(visible().match(/本店罐罐點數/g)?.length,1);
    } else {
      assert.match(visible(), /重新讀取會員資料/);
      assert.doesNotMatch(visible(), /乙店|本店罐罐點數|example-coupon/);
    }
    assert.deepEqual(flow.calls,[]);
    assert.equal(take.mock.callCount(),1);
  });
}
test('提早取得的最新餘額直接交給原會員頁，畫面和重新整理不會重用舊點數', async t => {
  const fresh = { ...member, pointsBalance: 2, totalPointsBalance: 2, rewardProgress: memberRewardProgress(2) };
  const take = t.mock.fn((id: string) => {
    assert.equal(id, 'offline');
    return Promise.resolve(Response.json({dashboard:fresh}));
  });
  Object.assign(window, { __rf1216ProfileBoot: {primary:false, take} });
  t.after(() => { delete window.__rf1216ProfileBoot; });
  const flow = await fixture(t, memberEntries.profile.path, member);
  assert.match(visible(), /本店罐罐點數2點再 8 點可兌換 NT\$200 店家折價券.*全部點數：2 點/);
  assert.equal(take.mock.callCount(),1);
  assert.deepEqual(flow.calls,[]);
  assert.equal(window.__rf1216ProfileBoot,undefined);
  const refresh = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '重新整理')!;
  await act(async () => refresh.click());
  assert.deepEqual(flow.calls,['/api/line/liff/me']);
  assert.match(visible(), /本店罐罐點數7點/);
});
test('會員頁從同一份資料顯示點數、預購與原來的券，捷徑只導覽', async t => {
  const flow = await fixture(t, memberEntries.profile.path, {
    ...member, pointsBalance: 13, rewardProgress: { ...member.rewardProgress, canRedeem: true, label: '可兌換 NT$200 店家折價券' },
  });
  assert.match(visible(), /13點.*目前可兌 1 張，兌換後下張進度 3\/10.*預購尾碼 rder.*example-coupon/);
  assert.doesNotMatch(visible(), /my-order/);
  for (const href of [memberEntries.enter_code.path, memberEntries.savings.path, '/liff/refill', '#records', '/liff/refill?orderId=my-order']) {
    assert.ok(document.querySelector(`a[href="${href}"]`));
  }
  assert.deepEqual(flow.calls, ['/api/line/liff/me']);
});
test('a retired partner with no label retains history and cannot be rebound from the profile', async t => {
  await fixture(t, memberEntries.profile.path, { ...member, storeName: null, storeUnavailable: true });
  assert.match(visible(), /請聯絡匠寵.*7點.*預購尾碼 rder.*example-coupon/);
  assert.ok(document.querySelector('a[href="/liff/refill?orderId=my-order"]'));
  assert.doesNotMatch(visible(), /補上合作店家|線上預購|尚未選擇/);
  assert.equal(document.querySelector('a[href^="/liff/register"]'), null);
});

test('a concurrent registration only reloads the member and continues to the same entry', async t => {
  const flow = await fixture(t, memberEntries.savings.registration, guest, { existing: true });
  await flow.submitTwice();
  assert.deepEqual(flow.calls, ['/api/line/liff/me', '/api/line/liff/register', '/api/line/liff/me']);
  assert.deepEqual(redirects, [memberEntries.savings.path]);
  assert.doesNotMatch(visible(), /會員資料已更新/);
});
test('unavailable LIFF setup offers only the correct one-to-one chat command for each entry', async () => {
  const { renderToStaticMarkup } = require('react-dom/server');
  for (const target of Object.values(memberEntries)) {
    const searchParams = Promise.resolve(Object.fromEntries(pathParams(target.registration)));
    const text = renderToStaticMarkup(await registerPage({ searchParams }));
    assert.ok(text.includes(target.fallback));
    assert.match(text, /補上取貨店家.*連結既有會員.*客服核對/);
    assert.equal(text.match(/聊天補登/g)?.length, 1);
    assert.doesNotMatch(text, /Vercel|LINE_LIFF_ID/);
  }
});
test('registration API ignores client update requests, and only new chat registrations get one prompt or welcome', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
  for (const next of [undefined, 'enter_code', 'savings', 'profile', 'refill']) {
    for (const existing of [false, true]) {
      registeredElsewhere = existing;
      followups.length = 0;
      const response = await POST(new Request('https://member.example.test/api/line/liff/register', {
        method: 'POST',
        body: JSON.stringify({ idToken: 'offline', name: '合成會員', registerOnly: false, next, signupStore: 'a', serial: '12345678' }),
      }));
      assert.equal(response.status, 200);
      assert.equal((await response.json()).isNew, !existing);
      assert.equal(registrationInput?.registerOnly, true);
      assert.equal(registrationInput?.serial, undefined);
      assert.deepEqual(followups, existing ? [] : next === 'enter_code' ? ['prompt'] : !next ? ['welcome'] : []);
    }
  }
});
test('a historical store label alone requires assistance before entering serials', async t => {
  await fixture(t, memberEntries.enter_code.path, { ...member, storeUnavailable: true, storeReferenceOnly: true });
  assert.match(visible(), /原店資料需要核對/);
  assert.doesNotMatch(visible(), /補上合作店家|8 位序號/);
  assert.equal(document.querySelector('form'), null);
});
test('retired partner with an actual store ID still has the original serial instructions', async t => {
  await fixture(t, memberEntries.enter_code.path, { ...member, storeUnavailable: true, storeReferenceOnly: false });
  assert.match(visible(), /請聯絡匠寵.*8 位序號/);
  assert.doesNotMatch(visible(), /補上合作店家|線上預購/);
});
