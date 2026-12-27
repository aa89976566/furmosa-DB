import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test, type TestContext } from 'node:test';

// Keep the real React effects, buttons and HTTP handlers. Stub only external
// boundaries so returning from checkout cannot contact LINE, ECPay or a DB.
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
const origin = 'https://refill.example.test';
const dom = new JSDOM('<div id="root"></div>', { url: origin + '/liff/refill' });
const React = require('react');
Object.assign(globalThis, { window: dom.window, document: dom.window.document, React, IS_REACT_ACT_ENVIRONMENT: true });
const { act } = React;
const { createRoot } = require('react-dom/client');
const internal = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
const originalLoad = internal._load.bind(Module);
const callbacks: string[] = [];
const paymentGate = { allowed: true, configured: true, liffId: 'offline-liff' };
let reconnectPath: string;
internal._load = (request, ...rest) => {
  if (request === '@/components/liff/liff-shell') return {
    LiffShell: (props: { reconnectPath: string; children: (ctx: { idToken: string }) => unknown }) => {
      reconnectPath = props.reconnectPath;
      return props.children({ idToken: 'offline' });
    },
  };
  if (request === '@/lib/line/liff-config') return { getLiffIdIfConfigured: () => paymentGate.liffId };
  if (request === '@/lib/refill/payment' || request === '@/lib/prisma' || request === '@prisma/client') {
    assert.fail(`LIFF page must not load ${request}`);
  }
  if (request === '@/lib/payments/ecpay/config') return {
    isEcpayCheckoutAllowed: () => paymentGate.allowed,
    isEcpayConfigured: () => paymentGate.configured,
  };
  if (request === '@/lib/refill/callback') return {
    parseEcpayFormBody: (body: string) => Object.fromEntries(new URLSearchParams(body)),
    handleEcpayCallback: async (params: { CustomField1: string }) => { callbacks.push(params.CustomField1); },
  };
  return originalLoad(request, ...rest);
};
const page = require('../../../app/liff/refill/page').default;
const { GET, POST } = require('../../../app/api/payments/ecpay/return/route');
internal._load = originalLoad;

test('原單首屏不載入結帳或 Prisma，付款仍須同時通過環境與設定檢查', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  t.after(() => { paymentGate.allowed = paymentGate.configured = true; });
  for (const [allowed, configured] of [[false, true], [true, false], [true, true]]) {
    Object.assign(paymentGate, { allowed, configured });
    const result = await page({ searchParams: Promise.resolve({ orderId: 'A' }) });
    assert.equal(result.props.orderId, 'A');
    assert.equal(result.props.paymentAvailable, allowed && configured);
  }
});

test('LINE 首次轉址保留會員入口，付款回跳優先鎖定原單，矛盾的編號不猜測', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  const entry = async (q: Record<string, string | undefined>) => page({ searchParams: Promise.resolve(q) });
  const profile = await entry({ view: 'profile' });
  for (const next of ['savings', 'enter_code']) {
    const restored = await entry({ 'liff.state': '/?view=profile&next=' + next });
    assert.equal(restored.type, profile.type);
    assert.equal(restored.props.mode, 'profile');
  }
  for (const query of [
    { view: 'profile', 'liff.state': '/?orderId=A&returnType=result' },
    { orderId: 'A', 'liff.state': '/?view=profile&next=savings' },
  ]) {
    const result = await entry(query);
    assert.notEqual(result.type, profile.type);
    assert.equal(result.props.orderId, 'A');
  }
  for (const query of [{ paid: '0' }, { returnType: '' }, { 'liff.state': '/?paid=0' }]) {
    const result = await entry(query);
    assert.equal(result.props.missingOrder, true, 'a return without an order must never select another purchase');
  }
  for (const state of ['/?orderId=B', '/?orderId=A&orderId=A']) {
    const result = await entry({ orderId: 'A', 'liff.state': state });
    assert.equal(result.props.orderId, null);
    assert.equal(result.props.missingOrder, true);
    assert.equal(result.props.reconnectPath, '/liff/refill?returnType=back');
  }
});

test('manual return and browser result preserve the original order but never assert payment', async (t) => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
  const originalEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'test';
  t.after(() => {
    if (originalEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalEnv;
  });
  const url = origin + '/api/payments/ecpay/return?orderId=A&paid=1';
  const manual = await GET(new Request(url));
  assert.equal(manual.status, 303);
  assert.equal(manual.headers.get('location'), 'https://liff.line.me/offline-liff?orderId=A');
  assert.deepEqual(callbacks, []);
  const auto = await POST(new Request(url, { method: 'POST', body: 'CustomField1=B&RtnCode=0' }));
  assert.equal(auto.status, 303);
  assert.equal(auto.headers.get('location'), 'https://liff.line.me/offline-liff?orderId=B&returnType=result');
  assert.deepEqual(callbacks, ['B']);
});

async function fixture(t: TestContext, status: string, searchParams: Record<string, unknown> = { orderId: 'A', paid: '1' }, cardTrial?: { member: string; allowed: boolean; priorOrderId?: string }, createFailure?: 'rolled-back' | 'committed' | 'unrelated', pickupPoints?: 'available' | 'duplicate' | 'credited' | 'review' | 'timeout', listing?: 'many' | 'remaining' | 'recent' | 'prior-with-draft' | 'inline',
  firstEligibility?: (opts: RequestInit) => Response | Promise<Response>,
  readOrder?: (attempt: number, opts: RequestInit) => Response | Promise<Response> | undefined) {
  const calls: string[] = [];
  const submissions: string[] = [];
  window.history.replaceState({ list: true }, '', '/liff/refill' + (searchParams.orderId === 'A' ? '?orderId=A' : ''));
  t.after(() => { window.history.replaceState(null, '', '/liff/refill'); });
  const checkout = { amount: 30, fields: { TotalAmount: '30', CustomField1: 'A' }, unavailable: false, block: '',
    result: 'payment_pending' };
  t.mock.method(window.HTMLFormElement.prototype, 'submit', function (this: HTMLFormElement) {
    submissions.push(String(new window.FormData(this).get('TotalAmount')));
    this.remove();
  });
  const timers = new Map<number, () => void>();
  let seq = 0;
  t.mock.method(window, 'setTimeout', (fn: () => void) => {
    timers.set(++seq, fn);
    return seq;
  });
  t.mock.method(window, 'clearTimeout', (id: number) => timers.delete(id));
  const order = {
    canCheckPickup: pickupPoints != null && status === 'paid_waiting_return',
    pickupBalance: pickupPoints === 'credited' ? 0 : undefined,
    pickupPoints: pickupPoints === 'duplicate' || pickupPoints === 'timeout' ? 'available' : pickupPoints,
    id: 'A', status, paymentPending: status === 'payment_pending', orderType: 'exchange', deliveryMode: 'exchange',
    canPay: status === 'payment_failed' || status === 'awaiting_extra_payment', canCancel: status === 'payment_failed',
    totalAmount: 99, extraDueAmount: 30, merchantName: '測試店', merchantId: 'store',
    canSelectAnotherFlavour: status === 'payment_failed' && !cardTrial, requestedFlavour: { id: 'x', name: '測試口味' },
  };
  if (cardTrial?.priorOrderId) Object.assign(order, {
    merchantName: '好好寵物美容', orderType: 'first', deliveryMode: 'first', totalAmount: 129,
    requestedFlavour: { id: 'y', name: '菜菜雞' },
  });
  const records = ['A', 'B', 'C', 'D', 'E', 'F'].map(id => ({
    id, orderType: 'first', flavourName: '菜菜雞', totalAmount: 129, storeName: '好好寵物美容',
    status: 'paid_waiting_return', statusLabel: '等待到店領取', createdAt: '2026-12-17T00:10:00Z',
  }));
  let pageReads = 0;
  let attemptedKey: string | undefined;
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    calls.push(url);
    assert.equal(opts.method, 'POST');
    if (url === '/api/refill/eligibility' && calls.length === 1 && firstEligibility) return firstEligibility(opts);
    if (status === 'expired-at-entry') return new Response('login required', { status: 401 });
    if (url === '/api/refill/orders/A/serial') {
      assert.deepEqual(JSON.parse(String(opts.body)), { idToken:'offline', serial:'01234567' });
      if (pickupPoints === 'timeout') throw Error('timeout');
      if (pickupPoints === 'duplicate') return Response.json({ alreadyCredited:true, balance:13 }, { status:409 });
      return Response.json({ pointsEarned:1, balance:4 });
    }
    if (listing && listing !== 'prior-with-draft' && ['/api/line/liff/me', '/api/refill/eligibility'].includes(url)) {
      const after = JSON.parse(String(opts.body)).ordersAfter;
      if (after) {
        assert.equal(after, 'E');
        if (checkout.block === 'changed-flavour') return Response.json({ orders: [
          { ...records[5], status: 'completed', statusLabel: '已領取', deliveredFlavourName: '棒棒牛' },
        ], more: false });
        if (checkout.block === 'expired-on-page') {
          return listing === 'many' ? new Response('login required', { status: 401 })
            : Response.json({ error: 'IdToken expired.' }, { status: 400 });
        }
        if (++pageReads === 1) return Response.json({ error: 'timeout' }, { status: 503 });
        return Response.json({ orders: records.slice(5), more: false });
      }
      if (url === '/api/refill/eligibility') return Response.json({
        store: { name: '好好寵物美容', merchantId: 'store' },
        openOrders: records.slice(listing === 'remaining' ? 1 : 0, 5), moreOpenOrders: true, flavours: [],
      });
    }
    if (url === '/api/line/liff/me') return Response.json({ dashboard: {
      registered: true, name: '會員', storeName: '好好寵物美容', pointsBalance: 0, totalPointsBalance: 1,
      petAgeYears: null, jarsDeposited: 0, rewardProgress: { label: '0/10' },
      recentCodes: [], availableCoupons: [],
      morePreorders: listing === 'recent',
      recentPreorders: listing === 'recent' ? records.slice(0, 5) : ['B', 'A'].map(id => ({
        id, flavourName: '菜菜雞', totalAmount: 129, storeName: '好好寵物美容',
        ...(order.status === 'completed' ? { status: 'completed', statusLabel: '已領取' }
          : { status: 'paid_waiting_return', statusLabel: '等待到店領取' }),
        createdAt: '2026-12-17T00:10:00Z',
      })),
    } });
    if (url === '/api/refill/orders') {
      const request = JSON.parse(String(opts.body));
      attemptedKey = request.idempotencyKey;
      assert.equal(request.requestedFlavourId, 'y');
      if (checkout.block === 'NO_RETURNABLE_JAR' || checkout.block === 'stock-offline') {
        assert.equal(request.requestedOrderType, 'exchange');
        return Response.json({ code: checkout.block === 'stock-offline' ? 'FLAVOUR_OUT_OF_STOCK' : checkout.block }, { status: 409 });
      }
      assert.equal(request.requestedOrderType, 'first');
      if (checkout.block === 'created') return Response.json({ reused: false, order: {
        ...order, id: 'B', status: 'draft', orderType: 'first', totalAmount: 129, requestedFlavour: { id: 'y', name: '菜菜雞' },
      } }, { status: 201 });
      if (cardTrial?.priorOrderId) {
        assert.equal(request.previewPriorOrderId, 'A');
        if (createFailure === 'committed') return new Response('Gateway timeout', { status: 504 });
        if (createFailure) return Response.json({ error: '系統忙碌中' }, { status: 500 });
        return Response.json({ reused: false, order: { ...order, id: 'B', status: 'draft', canPay: true } });
      }
      throw new DOMException('Timed out after insert', 'TimeoutError');
    }
    if (url === '/api/refill/orders/A/cancel') {
      assert.deepEqual(JSON.parse(String(opts.body)), { idToken: 'offline', reason: 'customer_restart_selection' });
      if (listing === 'remaining' || checkout.block === 'after-cancel-offline') return Response.json({ ok: true, status: 'cancelled' });
      if (checkout.block === 'cancel-incomplete') return Response.json({ ok: true });
      Object.assign(order, { status: 'payment_pending', paymentPending: true, canPay: false, canCancel: false });
      return Response.json({ code: 'PAYMENT_PENDING' }, { status: 409 });
    }
    if (url === '/api/refill/eligibility' && attemptedKey && checkout.block === 'stock-offline') throw Error('timeout');
    const recover = url === '/api/refill/eligibility' && attemptedKey && !cardTrial?.priorOrderId && !checkout.block;
    assert.deepEqual(JSON.parse(String(opts.body)), { idToken: 'offline', ...(recover ? { checkoutKey: attemptedKey } : {}) });
    if (url === '/api/refill/orders/A/extra-payment') {
      Object.assign(order, { paymentPending: true, canPay: false });
      return Response.json({
        amount: checkout.amount,
        checkout: { paymentUrl: 'https://checkout.invalid', fields: checkout.fields },
      });
    }
    if (url === '/api/refill/eligibility' && cardTrial?.priorOrderId && createFailure && calls.includes('/api/refill/orders')) {
      return Response.json({
        cardTrial: { member: 'furmosa-9903', allowed: true, trialOrderId: createFailure === 'committed' ? 'B' : undefined },
        store: { name: '好好寵物美容', merchantId: 'store' }, flavours: [],
        openOrders: [
          { id: 'A', merchantId: 'store', status, requestedFlavourId: 'y', totalAmount: 129 },
          ...(createFailure === 'rolled-back' ? [] : [
            { id: 'B', merchantId: 'store', status: 'draft', requestedFlavourId: 'y', totalAmount: 129 },
          ]),
        ],
      });
    }
    if (url === '/api/refill/eligibility' && checkout.block === 'expired') return new Response(null, { status: 401 });
    if (url === '/api/refill/eligibility' && ['offline', 'after-cancel-offline'].includes(checkout.block)) throw Error('offline');
    if (url === '/api/refill/orders/B' && !cardTrial && createFailure === 'committed') return new Response(null, { status: 401 });
    if (url === '/api/refill/eligibility') return Response.json({
      recoveredOrderId: recover && createFailure !== 'unrelated' ? 'B' : null,
      hasIssuedJar: true, hasAvailableJar: checkout.block !== 'NO_RETURNABLE_JAR',
      cardTrial, store: { name: cardTrial ? '好好寵物美容' : '測試店', merchantId: checkout.block === 'changed-store' ? 'other' : 'store' }, openOrders: cardTrial?.priorOrderId ? [
        { ...records[0], id: 'A', merchantId: 'store', status, requestedFlavourId: 'y', totalAmount: 129 },
        ...(listing === 'prior-with-draft' ? [
          { ...records[1], id: 'PAST', merchantId: 'store', status: 'draft', statusLabel: '尚未付款', requestedFlavourId: 'x', totalAmount: 129 },
        ] : []),
      ] : cardTrial ? [] : [
        { id: 'A', merchantId: 'store', requestedFlavourId: 'x', totalAmount: 99 },
        ...(calls.includes('/api/refill/orders') ? [
          { id: 'OTHER', merchantId: 'other', requestedFlavourId: 'y', totalAmount: 129, status: 'draft' },
          { id: 'B', merchantId: 'store', requestedFlavourId: 'y', totalAmount: 129, status: 'draft' },
        ] : []),
      ],
      flavours: [{ id: 'x', name: '測試口味', available: false }, { id: 'y', name: '菜菜雞', available: checkout.block !== 'none-left' }],
    });
    if (url === '/api/refill/orders/A/payment') {
      if (checkout.block) return Response.json({
        code: checkout.block, error: checkout.block === 'STORE_NOT_READY' ? '請聯絡匠寵協助更換合作店家' : '這款目前缺貨',
      }, { status: 409 });
      Object.assign(order, { status: 'payment_pending', paymentPending: true, canPay: false, canCancel: false });
      return Response.json({ code: 'PAYMENT_PENDING' }, { status: 409 });
    }
    if (url === '/api/refill/orders/B/payment' && checkout.unavailable) return new Response('Gateway timeout', { status: 504 });
    if (url === '/api/refill/orders/B/payment') return Response.json({
      amount: 129, checkout: { paymentUrl: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
        fields: { TotalAmount: '129', CustomField1: 'B' } },
    });
    if (paymentGate.liffId !== 'offline-liff' && url === '/api/refill/orders/B') {
      if (checkout.result === 'login-expired') return new Response(null, {status:401});
      return Response.json({ order: {
        ...order, id: 'B', status: checkout.result, paymentPending: checkout.result === 'payment_pending',
        canPay: false, canCancel: false,
      } });
    }
    if (url === '/api/refill/orders/B') return Response.json({ order: {
      ...order, id: 'B', orderType: 'first', deliveryMode: 'first', status: 'draft',
      totalAmount: 129, requestedFlavour: { id: 'y', name: '菜菜雞' },
    } });
    assert.equal(url, '/api/refill/orders/A');
    const response = readOrder?.(calls.length, opts);
    if (response) return response;
    if (order.status === 'login-expired') return Response.json({ code: 'LINE_TOKEN_EXPIRED' }, { status: 401 });
    if (order.status === 'denied') return Response.json({ code: 'ORDER_NOT_FOUND' }, { status: 404 });
    return Response.json({ order });
  });
  const container = document.getElementById('root')!;
  const root = createRoot(container);
  t.after(async () => { await act(async () => root.unmount()); });
  const entry = await page({ searchParams: Promise.resolve(searchParams) });
  await act(async () => root.render(listing === 'inline' ? React.cloneElement(entry, { inlineReceipt: true }) : entry));
  return {
    order, calls, timers, submissions, checkout,
    visible: () => container.textContent!,
    reopen: async (href: string) => {
      const target = new URL(href, origin);
      assert.equal(target.origin + target.pathname, origin + '/liff/refill');
      await act(async () => root.render(null));
      window.history.replaceState(null, '', target.href);
      const params = Object.fromEntries(target.searchParams);
      await act(async () => root.render(await page({ searchParams: Promise.resolve(params) })));
    },
    next: async () => {
      const first = timers.entries().next().value;
      assert.ok(first, 'missing follow-up status check');
      timers.delete(first[0]);
      await act(async () => first[1]());
    },
    click: async (text: RegExp, repeat = false) => {
      const button = [...container.querySelectorAll('button')].find((item) => text.test(item.textContent!));
      assert.ok(button && !button.disabled, 'missing action ' + text);
      await act(async () => { button.click(); if (repeat) button.click(); });
    },
  };
}

test('reconnect preserves A, waits for late confirmation and stops after payment', async (t) => {
  const view = await fixture(t, 'payment_pending');
  assert.equal(new URL(reconnectPath, origin).searchParams.get('orderId'), 'A');
  assert.match(view.visible(), /確認中金額NT\$99/);
  assert.doesNotMatch(view.visible(), /應付總額/);
  assert.match(view.visible(), /請勿重複付款/);
  assert.doesNotMatch(view.visible(), /綠界付款|取消這筆|付款完成啦/);
  Object.assign(view.order, { status: 'paid_waiting_return', paymentPending: false });
  await view.next();
  assert.match(view.visible(), /待領取|等待到店領取/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
  assert.equal(view.timers.size, 0);
});

test('試行付款結束後可取消，沒有重付或反覆查詢的按鈕', async t => {
  const view = await fixture(t, 'payment_pending');
  Object.assign(view.order, { status: 'payment_failed', paymentPending: false, canCancel: true, canPay: false });
  await view.next();
  assert.match(view.visible(), /這次付款已結束/);
  assert.match(view.visible(), /取消這筆/);
  assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款/);
  assert.deepEqual(view.submissions, []);
});

test('付款移交覆核時停止輪詢，只顯示原單和回會員中心，不再催付或取消', async t => {
  const view = await fixture(t, 'payment_pending');
  Object.assign(view.order, { status: 'payment_failed', paymentPending: false, paymentReview: true });
  await view.next();
  assert.match(view.visible(), /付款待核對/);
  assert.match(view.visible(), /請勿重複付款/);
  assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款|付款未完成|取消這筆|確認補款|另開/);
  assert.ok(document.querySelector('a[href="/liff/refill?view=profile"]'));
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.submissions, []);
});

test('原單已收款但另有待核對款時，保留取貨提示，不另開付款', async t => {
  const view = await fixture(t, 'payment_pending');
  Object.assign(view.order, { status: 'paid_waiting_return', paymentPending: false, paymentReview: true });
  await view.next();
  assert.match(view.visible(), /另有款項待核對/);
  assert.match(view.visible(), /待領取/);
  assert.doesNotMatch(view.visible(), /綠界付款|另開一次|取消這筆/);
  assert.deepEqual(view.submissions, []);
});

for (const [label, interrupted] of [
  ['網路中斷', () => { throw new TypeError('Load failed'); }],
  ['LINE 取消首次請求', () => { throw new DOMException('Fetch is aborted', 'AbortError'); }],
  ['回應中斷', () => new Response(new ReadableStream({
    start(controller) { controller.error(new DOMException('Fetch is aborted', 'AbortError')); },
  }), { status: 200 })],
] as const) {
  test(label + '後只重讀同一張已領取預購一次', async t => {
    const view = await fixture(t, 'completed', { 'liff.state': '/?orderId=A' }, priorTrial,
      undefined, 'credited', undefined, undefined, n => n === 1 ? interrupted() : undefined);
    assert.match(view.visible(), /重新讀取/);
    await view.next();
    assert.match(view.visible(), /已領取.*菜菜雞.*129/);
    assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款|另開一次|取消這筆/);
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
    assert.equal(view.timers.size, 0);
    assert.deepEqual(view.submissions, []);
  });
}

test('兩次中斷即停止，只提供重新讀取原單與回會員中心', async t => {
  const view = await fixture(t, 'completed', { orderId: 'A' }, priorTrial, undefined,
    'credited', undefined, undefined, n => {
      if (n <= 2) throw new TypeError('offline');
      return undefined;
    });
  await view.next();
  assert.equal(view.timers.size, 0);
  assert.match(view.visible(), /重新讀取這筆預購.*回會員中心/);
  assert.doesNotMatch(view.visible(), /更新付款狀態|前往綠界|取消這筆|已領取|待領取|offline/);
  await view.click(/重新讀取這筆預購/, true);
  assert.match(view.visible(), /已領取/);
  assert.deepEqual(view.calls, Array(3).fill('/api/refill/orders/A'));
  assert.deepEqual(view.submissions, []);
});

test('已離開原單就取消待重讀的計時器，不再查詢', async t => {
  const view = await fixture(t, 'completed', { orderId: 'A' }, undefined, undefined,
    undefined, undefined, undefined, () => { throw new TypeError('Load failed'); });
  assert.equal(view.timers.size, 1);
  await view.reopen('/liff/refill?returnType=back');
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('原單登入過期、查無資料或不同單號都不自動重讀', async t => {
  let response = new Response('', { status: 401 });
  const view = await fixture(t, 'completed', { orderId: 'A' }, undefined, undefined,
    undefined, undefined, undefined, () => response);
  assert.match(view.visible(), /重新連線 LINE/);
  assert.equal(view.timers.size, 0);
  for (const next of [Response.json({}, { status: 404 }), Response.json({ order: { id: 'B', status: 'completed' } })]) {
    response = next;
    await view.reopen('/liff/refill?orderId=A');
    assert.equal(view.timers.size, 0);
    assert.doesNotMatch(view.visible(), /已領取|前往綠界/);
  }
  assert.deepEqual(view.calls, Array(3).fill('/api/refill/orders/A'));
});

test('automatic checks are bounded and manual refresh still checks only the same order', async (t) => {
  const view = await fixture(t, 'payment_pending', { orderId: 'A' });
  assert.ok(view.timers.size);
  for (let i = 0; i < 10 && view.timers.size; ++i) await view.next();
  assert.equal(view.timers.size, 0);
  await view.click(/更新付款狀態/);
  assert.ok([...document.querySelectorAll('[role=status]')].some(s => s.textContent?.includes('仍在確認付款')));
  assert.equal(view.timers.size, 0);
  const count = view.calls.length;
  assert.ok(count > 1 && count <= 10);
  Object.assign(view.order, { status: 'completed', paymentPending: false });
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /已領取/);
  assert.doesNotMatch(view.visible(), /記得帶完整空罐|待領取|綠界付款/);
  assert.deepEqual(view.calls, Array(count + 1).fill('/api/refill/orders/A'));
});

test('a concurrent checkout conflict returns to status lookup and never resubmits', async (t) => {
  const view = await fixture(t, 'payment_failed');
  assert.match(view.visible(), /付款未完成|付款失敗/);
  assert.match(view.visible(), /應付總額NT\$99/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  await view.click(/綠界付款/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/payment', '/api/refill/orders/A']);
  assert.match(view.visible(), /請勿重複付款/);
  assert.doesNotMatch(view.visible(), /綠界付款|取消這筆/);
});

test('ordinary entry distinguishes paid amount from the extra payment at the store', async (t) => {
  const view = await fixture(t, 'awaiting_extra_payment', {});
  assert.match(view.visible(), /已付款\s*NT\$99/);
  assert.match(view.visible(), /待補[^0-9]*NT\$30/);
  assert.doesNotMatch(view.visible(), /付款完成啦|前往綠界付款/);
  Object.assign(view.order, { status: 'paid_waiting_return', deliveryMode: 'first', totalAmount: 129, extraDueAmount: 0 });
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /已付款\s*NT\$129/);
  assert.doesNotMatch(view.visible(), /記得帶完整空罐|待補/);
});

for (const status of ['cancelled', 'expired']) {
  test(status + ' cannot be paid or presented as pending', async (t) => {
    const view = await fixture(t, status);
    assert.match(view.visible(), /已取消|已過期|已逾期/);
    assert.doesNotMatch(view.visible(), /正在確認付款|付款完成啦|綠界付款/);
    assert.deepEqual([...document.querySelectorAll('a,button')].map(a => [a.textContent, a.getAttribute('href')]),
      [['回會員中心', '/liff/refill?view=profile']]);
    assert.deepEqual(view.calls, ['/api/refill/orders/A']);
    assert.deepEqual(view.submissions, []);
    assert.equal(view.timers.size, 0);
  });
}

test('a malformed or missing return order never selects the latest order', async (t) => {
  const view = await fixture(t, 'payment_failed', { returnType: 'result' });
  assert.deepEqual(view.calls, []);
  assert.doesNotMatch(view.visible(), /綠界付款/);
});

test('only an explicit top-up click opens the original NT$30 checkout, once even on double-click', async (t) => {
  const view = await fixture(t, 'awaiting_extra_payment');
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
  await view.click(/補付 NT\$30/, true);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/extra-payment', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, ['30']);
  assert.match(view.visible(), /補款確認中.*已付款\s*NT\$99.*確認中金額\s*NT\$30/);
  assert.doesNotMatch(view.visible(), /待補差額/);
  assert.match(view.visible(), /請勿重複付款/);
  assert.doesNotMatch(view.visible(), /補付 NT\$30/);
  assert.equal(view.timers.size, 1);
});

for (const mismatch of ['amount', 'TotalAmount', 'CustomField1']) {
  test('top-up checkout rejects mismatched ' + mismatch, async (t) => {
    const view = await fixture(t, 'awaiting_extra_payment');
    if (mismatch === 'amount') view.checkout.amount = 99;
    if (mismatch === 'TotalAmount') view.checkout.fields.TotalAmount = '99';
    if (mismatch === 'CustomField1') view.checkout.fields.CustomField1 = 'B';
    await view.click(/補付 NT\$30/);
    assert.deepEqual(view.submissions, []);
    assert.match(view.visible(), /不符|不同/);
    assert.doesNotMatch(view.visible(), /補付 NT\$30/);
  });
}

test('首罐試行環境不催補差額，舊單引導核對', async t => {
  const view = await fixture(t, 'awaiting_extra_payment');
  Object.assign(view.order, { canPay: false, extraPaymentRestricted: true });
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /未開放補款.*已付款NT\$99.*聯絡匠寵/);
  assert.doesNotMatch(view.visible(), /待補差額|補付|繼續前往|取消這筆/);
  assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?view=profile');
  assert.deepEqual(view.calls, ['/api/refill/orders/A','/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('既有補款確認中優先於試行限制，不得再收款', async t => {
  const view = await fixture(t, 'awaiting_extra_payment');
  Object.assign(view.order, { canPay: false, extraPaymentRestricted: true, paymentPending: true });
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /補款確認中.*請勿重複付款/);
  assert.doesNotMatch(view.visible(), /未開放補款|補付 NT/);
  assert.deepEqual(view.submissions, []);
});

test('invalid top-up data never suggests a zero balance or gives permission to pay', async (t) => {
  const view = await fixture(t, 'awaiting_extra_payment');
  view.order.extraDueAmount = 0;
  await view.click(/更新付款狀態/);
  assert.doesNotMatch(view.visible(), /NT\$0|補付 NT|付款完成啦/);
  assert.match(view.visible(), /聯絡匠寵/);
});

test('if cancellation races checkout, return to that order without offering another charge', async (t) => {
  const view = await fixture(t, 'payment_failed');
  await view.click(/取消這筆/);
  assert.equal(window.location.search, '?orderId=A');
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/cancel', '/api/refill/orders/A']);
  assert.match(view.visible(), /請勿重複付款/);
  assert.doesNotMatch(view.visible(), /綠界付款|取消這筆/);
});

test('customer can discover a store-initiated top-up from the waiting screen without reopening checkout', async (t) => {
  const view = await fixture(t, 'paid_waiting_return');
  assert.match(view.visible(), /待領取/);
  assert.match(view.visible(), /帶完整空罐/);
  assert.equal(view.timers.size, 0);
  Object.assign(view.order, { status: 'awaiting_extra_payment', canPay: true });
  await view.click(/查看取貨進度/);
  assert.match(view.visible(), /補付 NT\$30/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('補款完成保留原單、顯示總額與免帶空罐，不再稱首罐或要求再付款', async t => {
  const view = await fixture(t, 'awaiting_extra_payment');
  Object.assign(view.order, {
    status: 'paid_waiting_return', deliveryMode: 'first', baseAmount: 99, extraAmount: 30,
    totalAmount: 129, extraDueAmount: 0, canPay: false,
  });
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /已補差額 NT\$30.*不用帶空罐.*已付款\s*NT\$129/);
  assert.doesNotMatch(view.visible(), /首罐|請帶完整空罐|補付 NT|綠界付款|更新付款狀態/);
  assert.deepEqual(view.submissions, []);
  assert.equal(view.timers.size, 0);
});

test('first jar and already checked containers do not ask for another empty jar', async (t) => {
  const view = await fixture(t, 'old_container_verified');
  assert.match(view.visible(), /空罐已確認/);
  assert.doesNotMatch(view.visible(), /記得帶完整空罐/);
  Object.assign(view.order, { status: 'paid_waiting_return', orderType: 'first', deliveryMode: 'first', totalAmount: 129 });
  await view.click(/查看取貨進度/);
  assert.match(view.visible(), /不用帶空罐/);
  assert.match(view.visible(), /已付款\s*NT\$129/);
  assert.doesNotMatch(view.visible(), /記得帶完整空罐|補付 NT|綠界付款/);
});

test('expired session offers LINE reconnect for the original order only', async (t) => {
  const view = await fixture(t, 'payment_pending');
  view.order.status = 'login-expired';
  await view.next();
  assert.match(view.visible(), /重新連線 LINE/);
  assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=A');
  assert.doesNotMatch(view.visible(), /測試店|綠界付款/);
  assert.equal(view.timers.size, 0);
});

test('原單登入過期即使沒有 JSON，重新連線仍只回原單，不啟動查款或付款', async t => {
  const view = await fixture(t, 'expired-at-entry');
  assert.match(view.visible(), /登入已過期.*重新連線 LINE/);
  assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=A');
  assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款|取消這筆/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.submissions, []);
});

test('missing or foreign order cannot fall back to another order', async (t) => {
  const view = await fixture(t, 'denied');
  assert.match(view.visible(), /找不到這筆預購/);
  assert.doesNotMatch(view.visible(), /測試店|綠界付款|更新付款狀態/);
  await view.click(/重新讀取這筆預購/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
});

for (const state of ['after-cancel-offline', 'cancel-incomplete']) {
  test('只有已確認取消才移除原單網址，取消後載入失敗仍能回會員中心 ' + state, async t => {
    const view = await fixture(t, 'payment_failed');
    view.checkout.block = state;
    await view.click(/取消這筆/, true);
    if (state === 'after-cancel-offline') {
      assert.equal(window.location.search, '');
      assert.match(view.visible(), /已取消.*回會員中心/);
      assert.doesNotMatch(view.visible(), /更新付款|前往綠界/);
      assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/cancel', '/api/refill/eligibility']);
    } else {
      assert.equal(window.location.search, '?orderId=A');
      assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/cancel', '/api/refill/orders/A']);
    }
    assert.deepEqual(view.submissions, []);
  });
}

for (const state of ['created', 'recovered', 'expired', 'unrelated']) {
  test('從 A 另選 B 後重整與重登只回到已確認的訂單 ' + state, async t => {
    const view = await fixture(t, 'payment_failed', { orderId: 'A' }, undefined,
      state === 'unrelated' ? 'unrelated' : state === 'expired' ? 'committed' : undefined);
    for (const label of [/保留這筆，另選口味/, /第一次買罐/, /菜菜雞/, /確認這一罐/]) await view.click(label);
    assert.equal(window.location.search, '?orderId=A');
    if (state === 'created') {
      view.checkout.block = 'created';
      view.checkout.unavailable = true;
    }
    await view.click(/前往綠界付款/, true);
    assert.equal(window.location.href, origin + '/liff/refill?orderId=' + (state === 'unrelated' ? 'A' : 'B'));
    assert.equal(window.history.state.list, true);
    if (state === 'expired') {
      assert.match(view.visible(), /重新連線 LINE/);
      assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=B');
    }
    assert.equal(view.calls.filter(c => c === '/api/refill/orders').length, 1);
    assert.deepEqual(view.calls.filter(c => /payment|cancel/.test(c)), state === 'created' ? ['/api/refill/orders/B/payment'] : []);
    assert.deepEqual(view.submissions, []);
  });
}

test('a late first-jar insert recovers only the matching draft without retry or automatic payment', async t => {
  const view = await fixture(t, 'payment_failed', {});
  await view.click(/保留這筆，另選口味/);
  await view.click(/第一次買罐/);
  await view.click(/菜菜雞/);
  await view.click(/確認這一罐/);
  await view.click(/前往綠界付款/);
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A',
    '/api/refill/orders', '/api/refill/eligibility', '/api/refill/orders/B']);
  assert.match(view.visible(), /菜菜雞/);
  assert.deepEqual(view.submissions, []);
});

test('another tab buying the same flavour is never mistaken for a timed-out checkout', async t => {
  const view = await fixture(t, 'payment_failed', {}, undefined, 'unrelated');
  for (const label of [/保留這筆，另選口味/, /第一次買罐/, /菜菜雞/, /確認這一罐/, /前往綠界付款/]) await view.click(label);
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A',
    '/api/refill/orders', '/api/refill/eligibility']);
  assert.match(view.visible(), /請勿重複下單/);
  assert.doesNotMatch(view.visible(), /前往綠界|找回剛才/);
  assert.deepEqual(view.submissions, []);
});

test('select a different flavour without charging or cancelling the old pre-order', async t => {
  const view = await fixture(t, 'payment_failed', {});
  await view.click(/保留這筆，另選口味/);
  assert.match(view.visible(), /菜菜雞/);
  assert.doesNotMatch(view.visible(), /測試口味/);
  assert.equal(document.querySelector('a[href*="orderId="]')?.getAttribute('href'), '/liff/refill?orderId=A');
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

for (const mode of ['available', 'changed-store', 'expired', 'offline', 'none-left']) {
  test('會員清單直開 A，按下另選口味才查本人原店庫存 ' + mode, async t => {
    const view = await fixture(t, 'payment_failed', { orderId: 'A' });
    assert.deepEqual(view.calls, ['/api/refill/orders/A']);
    view.checkout.block = mode;
    await view.click(/保留這筆，另選口味/, true);
    if (mode === 'available') {
      assert.match(view.visible(), /查看保留的預購.*菜菜雞/);
      assert.doesNotMatch(view.visible(), /測試口味|本次計算價格/);
      assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=A');
    } else {
      assert.doesNotMatch(view.visible(), /菜菜雞|確認這一罐/);
      if (mode === 'changed-store') assert.match(view.visible(), /店家.*不同.*回會員中心/);
      if (mode === 'expired') {
        assert.match(view.visible(), /重新連線 LINE/);
        assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=A');
      }
      if (mode === 'none-left') assert.match(view.visible(), /目前沒有其他可預購的口味/);
      if (mode === 'offline') assert.match(view.visible(), /無法載入.*保留這筆，另選口味/);
    }
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/eligibility']);
    assert.deepEqual(view.submissions, []);
  });
}

test('限制首罐的試行單直開不顯示另選口味', async t => {
  const view = await fixture(t, 'payment_failed', { orderId: 'A' }, { member: 'offline', allowed: true });
  assert.doesNotMatch(view.visible(), /另選口味/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
});

for (const conflict of ['NO_RETURNABLE_JAR', 'stock-offline']) {
  test('另選口味時保留原單，空罐或庫存臨時變動不可自動改價或開付款 ' + conflict, async t => {
    const view = await fixture(t, 'payment_failed', {});
    view.checkout.block = conflict;
    for (const label of [/保留這筆，另選口味/, /我要換罐/, /菜菜雞/, /確認這一罐/, /前往綠界付款/]) await view.click(label);
    if (conflict === 'NO_RETURNABLE_JAR') {
      assert.match(view.visible(), /空罐已保留/);
      assert.doesNotMatch(view.visible(), /測試口味|本次計算價格|尚未找到空罐/);
      for (const label of ['我要換罐', '確認這一罐']) {
        assert.equal([...document.querySelectorAll('button')].find(el => el.textContent?.includes(label))?.disabled, true);
      }
      assert.equal(document.querySelector('a[href*="orderId="]')?.getAttribute('href'), '/liff/refill?orderId=A');
    } else {
      assert.match(view.visible(), /無法更新.*回會員中心/);
    }
    assert.doesNotMatch(view.visible(), /前往綠界|確認預購/);
    assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A', '/api/refill/orders', '/api/refill/eligibility']);
    assert.deepEqual(view.submissions, []);
  });
}

const priorTrial = { member: 'furmosa-9903', allowed: true, priorOrderId: 'A' };
test('paid first jar leads to pickup and the member centre, never another payment check', async t => {
  const view = await fixture(t, 'paid_waiting_return', { orderId: 'A', returnType: 'result' }, priorTrial);
  assert.match(view.visible(), /已付款，待領取/);
  assert.match(view.visible(), /好好寵物美容/);
  assert.match(view.visible(), /不用帶空罐/);
  assert.match(view.visible(), /菜菜雞/);
  assert.match(view.visible(), /已付款\s*NT\$129/);
  assert.doesNotMatch(view.visible(), /毛孩|更新付款狀態|查看取貨進度|另開一次|前往綠界|取消這筆/);
  assert.equal(document.querySelector('a')?.textContent, '回會員中心');
  assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?view=profile');
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('member centre links identical purchases by order ID and reconnects to the member centre', async t => {
  const view = await fixture(t, 'paid_waiting_return', { view: 'profile' });
  assert.equal(reconnectPath, '/liff/refill?view=profile');
  assert.deepEqual([...document.querySelectorAll('a[href*="orderId="]')].map(a => a.getAttribute('href')),
    ['/liff/refill?orderId=B', '/liff/refill?orderId=A']);
  assert.deepEqual(view.calls, ['/api/line/liff/me']);
  assert.deepEqual(view.submissions, []);
});

test('a paid test order alongside an older draft never opens a new test or resumes a charge', async t => {
  const view = await fixture(t, 'paid_waiting_return', {}, priorTrial, undefined, undefined, 'prior-with-draft');
  assert.match(view.visible(), /等待到店領取.*尚未付款/);
  assert.deepEqual([...document.querySelectorAll('a[href*="orderId="]')].map(a => a.getAttribute('href')),
    ['/liff/refill?orderId=A', '/liff/refill?orderId=PAST']);
  assert.doesNotMatch(view.visible(), /另開一次|前往綠界付款/);
  assert.deepEqual(view.calls, ['/api/refill/eligibility']);
  assert.deepEqual(view.submissions, []);
});

for (const [failure, firstRead, mode] of [
  ['連線中止', () => { throw new DOMException('Fetch is aborted', 'AbortError'); }, 'one'],
  ['逾時', () => { throw new DOMException('Request timed out', 'TimeoutError'); }, 'none'],
  ['回應中斷', () => new Response(new ReadableStream({
    start(controller) { controller.error(new DOMException('Fetch is aborted', 'AbortError')); },
  }), { status: 200 }), 'many'],
  ['連線失敗', () => { throw new TypeError('Failed to fetch'); }, 'one'],
] as const) {
  test('首次預購讀取' + failure + '後只手動重讀一次，依實際訂單數顯示 ' + mode, async t => {
    const view = await fixture(t, 'paid_waiting_return', {},
      mode === 'none' ? { member: 'offline', allowed: false } : undefined,
      undefined, undefined, mode === 'many' ? 'many' : undefined, firstRead);
    const read = '/api/refill/eligibility';
    assert.match(view.visible(), /暫時無法讀取預購.*重新讀取預購/);
    assert.doesNotMatch(view.visible(), /fetch|aborted|timed out|系統忙碌|付款|註冊/i);
    assert.deepEqual(view.calls, [read]);
    assert.equal(view.timers.size, 0);
    await view.click(/重新讀取預購/, true);
    assert.deepEqual(view.calls, mode === 'one' ? [read, read, '/api/refill/orders/A'] : [read, read]);
    assert.match(view.visible(), mode === 'one' ? /待領取|等待到店領取/ : mode === 'none' ? /這次要換罐嗎/ : /要查看哪一筆預購/);
    assert.deepEqual(view.submissions, []);
  });
}

for (const [status, code, message] of [
  [404, 'NOT_REGISTERED', /先去註冊/],
  [409, 'STORE_NOT_BOUND', /補上取貨店家/],
  [409, 'STORE_NOT_READY', /聯絡匠寵協助更換合作店家/],
] as const) {
  test('首次預購讀取保留專用引導 ' + code, async t => {
    const view = await fixture(t, 'paid_waiting_return', {}, undefined, undefined, undefined, undefined,
      () => Response.json({ code, error: '請聯絡匠寵協助更換合作店家' }, { status }));
    assert.match(view.visible(), message);
    assert.doesNotMatch(view.visible(), /重新讀取預購|綠界付款/);
    assert.deepEqual(view.calls, ['/api/refill/eligibility']);
    assert.deepEqual(view.submissions, []);
  });
}

test('離開預購入口會中止舊讀取，遲到的回應不能蓋過原單', async t => {
  let signal: AbortSignal | undefined;
  let finish!: (value: Response) => void;
  const view = await fixture(t, 'paid_waiting_return', {}, undefined, undefined, undefined, undefined, opts => {
    signal = opts.signal ?? undefined;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  assert.equal(signal?.aborted, false);
  await view.reopen('/liff/refill?orderId=A');
  assert.equal(signal?.aborted, true);
  await act(async () => finish(Response.json({ code: 'STORE_NOT_BOUND' }, { status: 409 })));
  assert.match(view.visible(), /待領取|等待到店領取/);
  assert.doesNotMatch(view.visible(), /補上取貨店家|重新讀取預購/);
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

for (const mode of ['many', 'recent'] as const) {
  const recent = mode === 'recent';
  const path = recent ? '/liff/refill?view=profile' : '/liff/refill';
  const endpoint = recent ? '/api/line/liff/me' : '/api/refill/eligibility';
  test('預購入口登入到期只提供重新連線，不重試原憑證 ' + mode, async t => {
    const view = await fixture(t, 'expired-at-entry', recent ? { view: 'profile' } : {});
    assert.match(view.visible(), /登入已過期.*重新連線 LINE/);
    assert.doesNotMatch(view.visible(), /儲存|讀取會員資料|綠界|註冊|Unexpected/);
    assert.equal(reconnectPath, path);
    assert.deepEqual(view.calls, [endpoint]);
    assert.deepEqual(view.submissions, []);
  });
  test('預購清單翻頁時登入過期仍保留原單連結，停止重試 ' + mode, async t => {
    const view = await fixture(t, 'payment_failed', recent ? { view: 'profile' } : {}, undefined, undefined, undefined, mode);
    view.checkout.block = 'expired-on-page';
    await view.click(/查看更多預購/, true);
    assert.match(view.visible(), /登入已過期.*重新連線 LINE/);
    assert.doesNotMatch(view.visible(), /重新載入|查看更多預購|儲存|綠界付款|IdToken/);
    assert.equal(reconnectPath, path);
    assert.deepEqual([...document.querySelectorAll('a[href*="orderId="]')].map(a => a.getAttribute('href')),
      ['A','B','C','D','E'].map(id => '/liff/refill?orderId=' + id));
    assert.deepEqual(view.calls, [endpoint, endpoint]);
    assert.deepEqual(view.submissions, []);
  });
}

test('已領取且有改款才在會員紀錄並列原預購與實際口味，仍連到同筆訂單', async t => {
  const view = await fixture(t, 'payment_failed', { view: 'profile' }, undefined, undefined, undefined, 'recent');
  assert.doesNotMatch(view.visible(), /實際領取/);
  view.checkout.block = 'changed-flavour';
  await view.click(/查看更多預購/, true);
  const delivered = document.querySelector('a[href="/liff/refill?orderId=F"]');
  assert.match(delivered?.textContent ?? '', /原預購：菜菜雞.*實際領取：棒棒牛.*好好寵物美容.*NT\$129.*已領取.*查看領取紀錄/);
  assert.equal(view.visible().match(/實際領取/g)?.length, 1);
  assert.deepEqual(view.calls, ['/api/line/liff/me', '/api/line/liff/me']);
  assert.deepEqual(view.submissions, []);
});

for (const mode of ['many', 'remaining', 'recent'] as const) {
  test('多筆預購依編號選單，分頁失敗可重讀，不誤付、不自動打開最新一筆 ' + mode, async t => {
    const params = mode === 'recent' ? { view: 'profile' } : mode === 'remaining' ? { orderId: 'A' } : {};
    const view = await fixture(t, 'payment_failed', params, undefined, undefined, undefined, mode);
    if (mode === 'remaining') await view.click(/取消這筆/, true);
    const links = () => [...document.querySelectorAll('a[href*="orderId="]')].map(a => a.getAttribute('href'));
    const expected = (mode === 'remaining' ? ['B', 'C', 'D', 'E'] : ['A', 'B', 'C', 'D', 'E'])
      .map(id => '/liff/refill?orderId=' + id);
    assert.deepEqual(links(), expected);
    assert.match(view.visible(), /菜菜雞.*好好寵物美容.*NT\$129.*等待到店領取/);
    assert.doesNotMatch(view.visible(), /前往綠界|取消這筆|另開一次|第一次買罐/);
    await view.click(/查看更多預購/, true);
    assert.match(view.visible(), /無法載入/);
    assert.deepEqual(links(), expected);
    await view.click(/重新載入/);
    assert.deepEqual(links(), [...expected, '/liff/refill?orderId=F']);
    const list = mode === 'recent' ? '/api/line/liff/me' : '/api/refill/eligibility';
    assert.deepEqual(view.calls, [...(mode === 'remaining' ? ['/api/refill/orders/A', '/api/refill/orders/A/cancel'] : []), list, list, list]);
    assert.deepEqual(view.submissions, []);
  });
}

test('a same-state pickup check gives visible feedback and never opens checkout', async t => {
  const view = await fixture(t, 'paid_waiting_return');
  assert.doesNotMatch(view.visible(), /更新付款狀態/);
  await view.click(/查看取貨進度/);
  assert.match(document.querySelector('[role=status]')?.textContent ?? '', /已確認，仍待領取/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('獨立領取頁可從首罐待領取直接更新為已領取，未查付款或自動送碼', async t => {
  const view = await fixture(t, 'paid_waiting_return', { orderId: 'A' }, priorTrial, undefined, 'available');
  assert.match(view.visible(), /已付款\s*NT\$129/);
  assert.equal(document.querySelector('#jar-serial'), null);
  assert.equal(view.timers.size, 0);
  view.order.status = 'completed';
  await view.click(/查看取貨進度/);
  assert.match(view.visible(), /已領取/);
  assert.ok(document.querySelector('#jar-serial'));
  assert.doesNotMatch(view.visible(), /更新付款狀態|查看取貨進度|綠界付款/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

for (const online of [true, false]) test('原單只計時一次，免按點數即可確認' + (online ? '送達' : '未送達'), async t => {
  const frames: FrameRequestCallback[] = [];
  const timings: string[] = [];
  const now = Math.round(window.performance.timeOrigin);
  const original = Object.getOwnPropertyDescriptors(window);
  const extras = {
    requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb),
    cancelAnimationFrame: () => {},
    __rf1216EntryTimes: [now, now, now, now, now, now],
    fetch: async (url: string) => {
      timings.push(url);
      if (online) return new Response(null, { status: 204 });
      throw new Error('test telemetry offline');
    },
  };
  Object.assign(window, extras);
  const view = await fixture(t, 'completed', { orderId: 'A' }, undefined, undefined, 'credited', 'inline');
  // Keep the frame API until React has run the receipt effect's cleanup.
  t.after(() => {
    for (const name of Object.keys(extras)) {
      if (original[name]) Object.defineProperty(window, name, original[name]);
      else Reflect.deleteProperty(window, name);
    }
  });
  assert.match(view.visible(), /已領取/);
  assert.deepEqual(timings, []);
  frames.shift()!(0);
  assert.deepEqual(timings, []);
  await act(async () => { frames.shift()!(16); });
  assert.match(view.visible(), online ? /秒 · 已記錄/ : /秒 · 未收到確認/);
  assert.deepEqual(timings, ['/api/line/liff/entry-timing']);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
  assert.match(view.visible(), /已領取/);
});

test('已領取原單點擊點數只讀一次會員，不重開 LINE、預購或付款，返回仍是原單', async t => {
  const view = await fixture(t, 'completed', { orderId: 'A' }, undefined, undefined, 'credited');
  const link = document.querySelector<HTMLAnchorElement>('a[href="/liff/refill?view=profile"]')!;
  assert.equal(link.textContent, '查看我的點數');
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  const before = window.location.href;
  const size = window.history.length;
  await act(async () => {
    for (let tap = 0; tap < 2; tap++) {
      const event = new window.MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      assert.ok(event.defaultPrevented);
    }
  });
  assert.equal(window.history.length, size + 1);
  assert.equal(window.location.search, '?view=profile');
  assert.match(view.visible(), /本店罐罐點數0\s*點.*全部點數：1 點/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/line/liff/me']);
  await act(async () => {
    window.history.replaceState(null, '', before);
    window.dispatchEvent(new window.PopStateEvent('popstate'));
  });
  assert.match(view.visible(), /已領取/);
  assert.doesNotMatch(view.visible(), /前往綠界付款|更新付款狀態/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/line/liff/me', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

for (const mode of ['inline', 'pending', 'regular'] as const) {
  test('會員中心只在獨立 Preview 內重讀同筆已領取原單 ' + mode, async t => {
    const view = await fixture(t, 'completed', { orderId: 'A' }, undefined, undefined, 'credited',
      mode === 'regular' ? undefined : 'inline');
    if (mode === 'pending') view.order.status = 'paid_waiting_return';
    await act(async () => document.querySelector<HTMLAnchorElement>('a[href="/liff/refill?view=profile"]')!.click());
    const profileUrl = window.location.href;
    const size = window.history.length;
    const tap = (id: string, ctrlKey = false) => {
      const link = document.querySelector<HTMLAnchorElement>(`a[href="/liff/refill?orderId=${id}"]`)!;
      let handled = false;
      document.addEventListener('click', event => {
        handled = event.defaultPrevented;
        event.preventDefault(); // Avoid jsdom navigation for ordinary hrefs.
      }, { once: true });
      link.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey }));
      return handled;
    };
    assert.equal(tap('B'), false);
    assert.equal(tap('A', true), false);
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/line/liff/me']);
    if (mode !== 'inline') {
      assert.equal(tap('A'), false);
      assert.equal(window.location.href, profileUrl);
      return;
    }
    view.order.pickupBalance = 3;
    await act(async () => {
      assert.equal(tap('A'), true);
      assert.equal(tap('A'), true);
    });
    assert.equal(window.location.search, '?orderId=A');
    assert.equal(window.history.length, size + 1);
    assert.match(view.visible(), /已領取.*這罐曾獲得 1 點。.*本店目前可用 3 點/);
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/line/liff/me', '/api/refill/orders/A']);
    await act(async () => {
      window.history.replaceState(null, '', profileUrl);
      window.dispatchEvent(new window.PopStateEvent('popstate'));
    });
    assert.match(view.visible(), /本店罐罐點數/);
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/line/liff/me', '/api/refill/orders/A', '/api/line/liff/me']);
    assert.deepEqual(view.submissions, []);
  });
}

for (const state of ['available', 'duplicate', 'credited', 'review', 'timeout'] as const) {
  test('collected jar in LINE, ' + state, async t => {
    const view = await fixture(t, 'completed', { orderId:'A' }, undefined, undefined, state);
    const field = document.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
    if (state === 'credited' || state === 'review') {
      assert.equal(field, null);
      if (state === 'credited') {
        assert.match(view.visible(), /這罐曾獲得 1 點。.*本店目前可用 0 點。.*查看我的點數/);
        assert.doesNotMatch(view.visible(), /已入帳|目前共有|集點成功/);
        assert.deepEqual(view.calls, ['/api/refill/orders/A']);
      } else {
        assert.match(view.visible(), /聯絡匠寵/);
        assert.doesNotMatch(view.visible(), /曾獲得|本店目前可用|查看我的點數/);
      }
      assert.equal(view.calls.length, 1);
      return;
    }
    assert.ok(field);
    assert.ok(document.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled);
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(field, '01234567');
      field.dispatchEvent(new window.Event('input', { bubbles:true }));
    });
    await view.click(/登錄序號集 1 點/, true);
    assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/serial']);
    assert.match(view.visible(), state === 'available' ? /已加 1 點/ : state === 'duplicate' ? /不會重複加點/ : /回會員中心確認/);
    if (state === 'timeout') assert.doesNotMatch(view.visible(), /本店目前可用|查看我的點數/);
    else {
      assert.match(view.visible(), state === 'duplicate' ? /本店目前可用 13 點。/ : /本店目前可用 4 點。/);
      const link = document.querySelectorAll('a[href="/liff/refill?view=profile"]');
      assert.equal(link.length, 1);
      assert.equal(link[0].textContent, '查看我的點數');
    }
    assert.doesNotMatch(view.visible(), /登錄序號集 1 點|更新付款狀態|綠界付款/);
    assert.deepEqual(view.submissions, []);
  });
}

test('a collected jar has no payment action and points require the serial', async t => {
  const view = await fixture(t, 'completed');
  assert.match(view.visible(), /已領取/);
  assert.match(view.visible(), /8 位序號/);
  assert.match(view.visible(), /回會員中心/);
  assert.doesNotMatch(view.visible(), /更新付款狀態|查看取貨進度|待領取|綠界付款/);
  assert.equal(view.timers.size, 0);
});

test('a checkout server error reloads just the new order, without submitting the form or creating another order', async t => {
  const view = await fixture(t, 'paid_waiting_return', {}, priorTrial);
  view.checkout.unavailable = true;
  await view.click(/另開一次綠界測試/);
  await view.click(/前往綠界付款/, true);
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A', '/api/refill/orders',
    '/api/refill/orders/B/payment', '/api/refill/orders/B']);
  assert.deepEqual(view.submissions, []);
  assert.match(view.visible(), /暫時無法開啟綠界/);
  assert.doesNotMatch(view.visible(), /付款完成|系統忙碌中/);
});

for (const outcome of ['rolled-back', 'committed', 'unrelated'] as const) {
  test('a server failure during Preview creation checks only the exact trial, no repost: ' + outcome, async t => {
    const view = await fixture(t, 'paid_waiting_return', {}, priorTrial, outcome);
    await view.click(/另開一次綠界測試/);
    await view.click(/前往綠界付款/, true);
    assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A', '/api/refill/orders',
      '/api/refill/eligibility', ...(outcome === 'committed' ? ['/api/refill/orders/B'] : [])]);
    assert.deepEqual(view.submissions, []);
    if (outcome === 'committed') assert.match(view.visible(), /已找回剛才的預購/);
    else {
      assert.match(view.visible(), /請勿重複下單/);
      assert.match(view.visible(), /回會員中心/);
      assert.doesNotMatch(view.visible(), /付款完成|前往綠界付款|系統忙碌中/);
    }
  });
}

test('a paid Preview order stays read-only and a separate card test needs two deliberate steps', async t => {
  const view = await fixture(t, 'paid_waiting_return', {}, priorTrial);
  assert.match(view.visible(), /待領取/);
  assert.match(view.visible(), /furmosa-9903/);
  await view.click(/另開一次綠界測試/);
  assert.match(view.visible(), /確認新測試單/);
  assert.match(view.visible(), /請勿使用真卡/);
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A']);
  await view.click(/返回原訂單/);
  await view.click(/另開一次綠界測試/);
  await view.click(/前往綠界付款/, true);
  assert.equal(view.calls.filter(c => c === '/api/refill/orders').length, 1);
  assert.deepEqual(view.calls.filter(c => /payment|cancel/.test(c)), ['/api/refill/orders/B/payment']);
  assert.deepEqual(view.submissions, ['129']);
});

for (const [label, params, trial] of [
  ['explicit return', { orderId: 'A', returnType: 'result' }, priorTrial],
  ['wrong account', {}, { ...priorTrial, allowed: false }],
  ['different order', {}, { ...priorTrial, priorOrderId: 'C' }],
] as const) {
  test('no new trial on ' + label, async t => {
    const view = await fixture(t, 'paid_waiting_return', params, trial);
    assert.doesNotMatch(view.visible(), /另開一次綠界測試|前往綠界付款/);
    assert.deepEqual(view.submissions, []);
  });
}

for (const allowed of [false, true]) {
  test('Preview card trial shows the signed-in member and gates new checkout, allowed=' + allowed, async t => {
    const member = allowed ? 'furmosa-9904' : 'furmosa-9903';
    const view = await fixture(t, 'draft', {}, { member, allowed });
    await view.click(/第一次買罐/);
    await view.click(/菜菜雞/);
    await view.click(/確認這一罐/);
    assert.ok(view.visible().includes(member));
    const button = [...document.querySelectorAll('button')].find(x => x.textContent?.includes('前往綠界付款'));
    assert.ok(button);
    assert.equal(button.disabled, !allowed);
    if (allowed) assert.match(view.visible(), /請勿使用真卡/);
    else button.click();
    assert.deepEqual(view.calls, ['/api/refill/eligibility']);
    assert.deepEqual(view.submissions, []);
  });
}

function configurePreviewReturn(t: TestContext) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const testApp = '2011004252-lFGArUGj';
  Object.assign(process.env, {
    VERCEL_BRANCH_URL: 'refill-test.vercel.app', VERCEL_ENV: 'preview', APP_ENV: 'preview',
    ECPAY_PREVIEW_STAGE_ENABLED: 'true', LINE_LIFF_ID_REFILL: testApp,
    ECPAY_PREVIEW_LIFF_ID: testApp, LINE_LOGIN_CHANNEL_ID: '2011004252',
  });
  return testApp;
}

function previewPage(t: TestContext) {
  paymentGate.liffId = configurePreviewReturn(t);
  process.env.VERCEL_GIT_COMMIT_REF = 'codex/rf1216';
  t.after(() => { paymentGate.liffId = 'offline-liff'; });
}

async function submitPreview(t: TestContext) {
  previewPage(t);
  const view = await fixture(t, 'paid_waiting_return', {}, priorTrial);
  await view.click(/另開一次綠界測試/);
  assert.match(view.visible(), /交易資料傳輸中.*會員中心.*請勿重複付款/);
  await view.click(/前往綠界付款/, true);
  assert.equal(window.location.search, '?orderId=B');
  assert.deepEqual(view.submissions, ['129']);
  return view;
}

test('Preview 綠界頁離開前不搶查，從 LINE 快取回來只讀新單一次，不再送表單', async t => {
  const view = await submitPreview(t);
  assert.equal(view.calls.at(-1), '/api/refill/orders/B/payment');
  assert.doesNotMatch(view.visible(), /已付款，待領取|前往綠界付款|取消這筆/);
  await act(async () => window.dispatchEvent(new window.Event('pagehide')));
  assert.equal(view.timers.size, 0);
  view.checkout.result = 'paid_waiting_return';
  await act(async () => {
    window.dispatchEvent(new window.PageTransitionEvent('pageshow', {persisted:true}));
    document.dispatchEvent(new window.Event('visibilitychange'));
  });
  assert.match(view.visible(), /已付款，待領取.*好好寵物美容.*菜菜雞.*已付款NT\$129.*預購編號B/);
  assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款|另開一次|取消這筆/);
  await act(async () => {
    window.dispatchEvent(new window.Event('pagehide'));
    window.dispatchEvent(new window.Event('pageshow'));
  });
  assert.deepEqual(view.calls, ['/api/refill/eligibility', '/api/refill/orders/A', '/api/refill/orders',
    '/api/refill/orders/B/payment', '/api/refill/orders/B']);
  assert.deepEqual(view.submissions, ['129']);
  assert.equal(view.timers.size, 0);
});

test('Preview 手機無法開啟綠界時只查原單，切到背景暫停，返回前景立即更新', async t => {
  let visibility = 'visible';
  t.mock.getter(document, 'visibilityState', () => visibility as DocumentVisibilityState);
  const view = await submitPreview(t);
  assert.match(view.visible(), /請勿重複付款/);
  await view.next();
  assert.match(view.visible(), /正在確認付款/);
  assert.equal(view.timers.size, 1);
  visibility = 'hidden';
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  assert.equal(view.timers.size, 0);
  view.checkout.result = 'paid_waiting_return';
  visibility = 'visible';
  await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  await act(async () => window.dispatchEvent(new window.Event('pageshow')));
  assert.match(view.visible(), /已付款，待領取.*預購編號B/);
  assert.deepEqual(view.calls.slice(4), ['/api/refill/orders/B', '/api/refill/orders/B']);
  assert.deepEqual(view.submissions, ['129']);
  assert.equal(view.timers.size, 0);
});

test('Preview 返回時登入過期，只能重連剛送出的新單', async t => {
  const view = await submitPreview(t);
  view.checkout.result = 'login-expired';
  await act(async () => window.dispatchEvent(new window.PageTransitionEvent('pageshow',{persisted:true})));
  assert.match(view.visible(), /登入已過期/);
  assert.equal(document.querySelector('a')?.getAttribute('href'), '/liff/refill?orderId=B');
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.submissions,['129']);
});

test('Preview 恢復後先收到待確認，第二個顯示事件不能再查一次，逾時後回前景仍可更新', async t => {
  let visibility = 'visible';
  t.mock.getter(document, 'visibilityState', () => visibility as DocumentVisibilityState);
  const view = await submitPreview(t);
  const toggle = async (value: string) => {
    visibility = value;
    await act(async () => document.dispatchEvent(new window.Event('visibilitychange')));
  };
  await toggle('hidden');
  await toggle('visible');
  await act(async () => window.dispatchEvent(new window.PageTransitionEvent('pageshow', {persisted:true})));
  assert.deepEqual(view.calls.slice(4), ['/api/refill/orders/B']);
  for (let n = 0; n < 5; n++) await view.next();
  assert.equal(view.timers.size, 0);
  assert.match(view.visible(), /正在確認付款/);
  assert.doesNotMatch(view.visible(), /已付款，待領取|前往綠界付款|取消這筆/);
  await toggle('hidden');
  view.checkout.result = 'paid_waiting_return';
  await toggle('visible');
  assert.match(view.visible(), /已付款，待領取.*預購編號B/);
  assert.deepEqual(view.calls.slice(4), Array(7).fill('/api/refill/orders/B'));
  assert.deepEqual(view.submissions, ['129']);
});

test('Preview 只記錄付款返回入口，不輸出查詢參數，也不將入口標記當作入帳', async t => {
  previewPage(t);
  const log = t.mock.method(console, 'info', () => {});
  await page({ searchParams: Promise.resolve({orderId:'TEST1'}) });
  await page({ searchParams: Promise.resolve({orderId:'TEST1', 'liff.state':'/?orderId=B&returnType=result'}) });
  const view = await fixture(t, 'payment_pending', { 'liff.state': '/?orderId=A&returnType=result' }, priorTrial);
  assert.deepEqual(log.mock.calls.map(c=>c.arguments), [['rf1216-entry document'],['rf1216-entry result']]);
  assert.match(view.visible(), /正在確認付款/);
  assert.doesNotMatch(view.visible(), /已付款，待領取|前往綠界付款/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('Preview 待領取畫面繪製才自動回報時間，不帶會員或訂單資料', async t => {
  previewPage(t);
  const frames: FrameRequestCallback[] = [];
  const uploads: RequestInit[] = [];
  Object.assign(window, {
    requestAnimationFrame(fn: FrameRequestCallback) { return frames.push(fn); },
    cancelAnimationFrame() {},
    __rf1216EntryTimes: [1000, 1000, 1000, 1005, 1010, 1030],
    fetch: async (target: string, opts: RequestInit) => {
      assert.equal(target, '/api/line/liff/entry-timing');
      uploads.push(opts);
      return new Response(null, {status:204});
    },
  });
  t.mock.method(window.performance, 'now', () => 200);
  const view = await fixture(t, 'paid_waiting_return', {orderId:'A', returnType:'result'}, priorTrial);
  t.after(() => {
    for (const key of ['requestAnimationFrame','cancelAnimationFrame','__rf1216EntryTimes','fetch']) Reflect.deleteProperty(window, key);
  });
  assert.match(view.visible(), /已付款，待領取.*菜菜雞.*已付款NT\$129/);
  assert.equal(uploads.length,0);
  await act(async () => { frames.shift()!(0); frames.shift()!(0); });
  assert.equal(uploads.length,1);
  assert.equal(uploads[0].body,'[0,0,5,5,20,170,0,0]');
  assert.equal(uploads[0].referrerPolicy,'origin');
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('Preview browser return stays on the branch unless explicitly bound to the isolated test app', async t => {
  const testApp = configurePreviewReturn(t);
  const url = 'https://refill-test.vercel.app/api/payments/ecpay/return?orderId=N&paid=1';
  const read = async () => (await GET(new Request(url))).headers.get('location');
  assert.equal(await read(), 'https://liff.line.me/' + testApp + '?orderId=N');
  process.env.LINE_LOGIN_CHANNEL_ID = '123';
  assert.equal(await read(), 'https://refill-test.vercel.app/liff/refill?orderId=N');
  process.env.LINE_LOGIN_CHANNEL_ID = '2011004252';
  process.env.ECPAY_PREVIEW_LIFF_ID = process.env.LINE_LIFF_ID_REFILL = '123-other';
  assert.equal(await read(), 'https://refill-test.vercel.app/liff/refill?orderId=N');
});

test('首罐舊卡回跳仍在確認時只提供查款，保留原單金額，不顯示應付金額', async t => {
  const view = await fixture(t, 'payment_pending', { 'liff.state': '/?orderId=A&returnType=result' }, priorTrial);
  assert.match(view.visible(), /正在確認付款.*菜菜雞.*確認中金額NT\$129.*訂單編號A/);
  assert.doesNotMatch(view.visible(), /應付總額|付款未完成|取消這筆|另開一次|綠界付款/);
  assert.deepEqual([...document.querySelectorAll('a,button')].map(a => a.textContent), ['更新付款狀態']);
  await view.click(/更新付款狀態/);
  assert.match(view.visible(), /仍在確認付款，請勿重複付款/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('Preview 手機回跳模擬，登入過期後仍只讀同一筆首罐的待領取與已領取狀態', async t => {
  const testApp = configurePreviewReturn(t);
  const before = [...callbacks];
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const response = await GET(new Request('https://refill-test.vercel.app/api/payments/ecpay/return?orderId=A&paid=1'));
  assert.equal(response.status, 303);
  const target = new URL(response.headers.get('location'));
  assert.equal(target.href, 'https://liff.line.me/' + testApp + '?orderId=A');
  assert.equal(network.mock.callCount(), 0);
  network.mock.restore();

  // Simulate LINE carrying the redirect query into the first LIFF load.
  const view = await fixture(t, 'login-expired', { 'liff.state': '/' + target.search }, priorTrial, undefined, 'available');
  const href = document.querySelector('a')?.getAttribute('href');
  assert.equal(href, '/liff/refill?orderId=A');
  assert.equal(reconnectPath, href);
  assert.match(view.visible(), /登入已過期.*重新連線 LINE/);
  assert.doesNotMatch(view.visible(), /已付款|綠界付款|取消這筆/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A']);

  Object.assign(view.order, { status: 'paid_waiting_return', canCheckPickup: true });
  await view.reopen(href);
  assert.equal(reconnectPath, href);
  const summary = /好好寵物美容.*菜菜雞.*已付款NT\$129.*預購編號A/;
  assert.match(view.visible(), /已付款，待領取/);
  assert.match(view.visible(), summary);
  assert.doesNotMatch(view.visible(), /更新付款狀態|綠界付款|另開一次|取消這筆/);
  assert.equal(document.querySelector('#jar-serial'), null);
  assert.equal(view.timers.size, 0);

  view.order.status = 'completed';
  await view.click(/查看取貨進度/);
  assert.match(view.visible(), /已領取/);
  assert.match(view.visible(), summary);
  assert.doesNotMatch(view.visible(), /待領取|查看取貨進度|更新付款狀態|綠界付款|另開一次|取消這筆/);
  assert.ok(document.querySelector('#jar-serial'));
  assert.equal(window.location.pathname + window.location.search, href);
  assert.equal(view.timers.size, 0);
  assert.deepEqual(view.calls, Array(3).fill('/api/refill/orders/A'));
  assert.deepEqual(view.submissions, []);
  assert.deepEqual(callbacks, before);
});

test('付款前缺貨會重讀原單，只允許明確取消並改選，無自動取消或付款', async t => {
  const view = await fixture(t, 'payment_failed');
  view.checkout.block = 'FLAVOUR_OUT_OF_STOCK';
  await view.click(/綠界付款/);
  assert.match(view.visible(), /這款目前缺貨.*取消這筆並重新選擇/);
  assert.doesNotMatch(view.visible(), /綠界付款|保留這筆/);
  assert.deepEqual(view.calls, ['/api/refill/orders/A', '/api/refill/orders/A/payment', '/api/refill/orders/A']);
  assert.deepEqual(view.submissions, []);
});

test('付款前店家下架只引導聯絡匠寵，不以缺貨或重付提示取代', async t => {
  const view = await fixture(t, 'payment_failed');
  view.checkout.block = 'STORE_NOT_READY';
  await view.click(/綠界付款/);
  assert.match(view.visible(), /聯絡匠寵協助更換合作店家.*回會員中心/);
  assert.doesNotMatch(view.visible(), /缺貨|綠界付款|取消這筆/);
  assert.deepEqual(view.submissions, []);
});

test('已領取清楚區分預購與領取口味，不虛構零克規格', async t => {
  const view = await fixture(t, 'paid_waiting_return');
  Object.assign(view.order, {
    status: 'completed', deliveredFlavour: { id: 'y', name: '菜菜雞', weightGrams: 0 }, deliveredQuantity: 1,
  });
  await view.click(/查看取貨進度/);
  assert.match(view.visible(), /預購品項測試口味.*實際領取菜菜雞 × 1 罐/);
  assert.doesNotMatch(view.visible(), /0g|綠界付款/);
});

test('重新讀取時若付款已成立，待領取優先於較早的缺貨訊息', async t => {
  const view = await fixture(t, 'payment_failed');
  view.checkout.block = 'FLAVOUR_OUT_OF_STOCK';
  Object.assign(view.order, { status: 'paid_waiting_return', canPay: false, canCancel: false });
  await view.click(/綠界付款/);
  assert.match(view.visible(), /已付款，待領取/);
  assert.doesNotMatch(view.visible(), /缺貨|取消這筆|綠界付款/);
  assert.deepEqual(view.submissions, []);
});
