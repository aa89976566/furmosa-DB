import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { POST } from '@/app/api/cron/automation-jobs/refill-payments/route';
import targets from '@/config/deployment-targets.json';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { prisma } from '@/lib/prisma';
import { handleEcpayCallback } from '@/lib/refill/callback';
import { getRefillOrderForCustomer } from '@/lib/refill/service';
import { listPreviewRefillPaymentReviews } from '@/lib/refill/preview-payment-reconciliation';
import { consumePaymentLookup, schedulePaymentLookups } from '@/lib/refill/preview-payment-queue';
import { refillPaymentState } from '@/lib/refill/payment-state';
import { trialKey } from '@/lib/refill/preview-card';
import { previewRefillChecks } from '@/scripts/preview-refill-check';

const request = (auth = 'Bearer test-cron') => new Request('https://example.test/api/cron/automation-jobs/refill-payments', {
  method: 'POST', headers: { authorization: auth },
});
const gateway = {
  MerchantID: '3002607', MerchantTradeNo: 'RFTEST0001', CustomField1: 'test-order',
  TradeNo: 'test-gateway', TradeAmt: '129', PaymentType: 'Credit_CreditCard',
};
function signed(params: Record<string, string>) {
  return { ...params, CheckMacValue: generateCheckMacValue(params, 'synthetic-key', 'synthetic-iv') };
}
const paid = signed({ ...gateway, TradeStatus: '1', PaymentDate: '2026/12/01 13:15:07' });
const notice = signed({ ...gateway, SimulatePaid: '0', RtnCode: '1' });
const pending = signed({ ...gateway, TradeStatus: '0' });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

test('Preview readiness identifies a closed relay without reporting any settings or making a request', t => {
  const { state } = fixture(t);
  process.env.ECPAY_PREVIEW_TEST_MEMBERS = 'furmosa-9999';
  assert.deepEqual(previewRefillChecks(), []);
  process.env.ECPAY_PREVIEW_STAGE_RELAY_URL = 'inactive';
  process.env.ECPAY_PREVIEW_TEST_MEMBERS = 'disabled';
  assert.deepEqual(previewRefillChecks(), ['relay', 'members']);
  process.env.ECPAY_PREVIEW_UNTIL = '0';
  assert.deepEqual(previewRefillChecks(), ['window', 'relay', 'members']);
  process.env.VERCEL_GIT_COMMIT_REF = 'other';
  assert.equal(previewRefillChecks(), null);
  process.env.VERCEL_GIT_COMMIT_REF = 'codex/rf1216';
  process.env.VERCEL_ENV = 'production';
  assert.equal(previewRefillChecks(), null);
  assert.equal(state.scans, 0);
  assert.deepEqual(state.urls, []);
});

function fixture(t: TestContext, age = 11) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const host = 'refill-preview.vercel.app';
  const liff = '2011004252-lFGArUGj';
  Object.assign(process.env, {
    APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: host, VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    EXTERNAL_EFFECTS_MODE: 'disabled', ECPAY_PREVIEW_RECONCILE_ENABLED: 'true', CRON_SECRET: 'test-cron',
    DATABASE_URL: `postgresql://db.${targets.preview.database.projectRef}.supabase.co/postgres`,
    ECPAY_PREVIEW_LIFF_ID: liff, LINE_LIFF_ID_REFILL: liff, LINE_LOGIN_CHANNEL_ID: '2011004252',
    ECPAY_PREVIEW_STAGE_ENABLED: 'true', ECPAY_PREVIEW_UNTIL: String(Date.now() + 60_000),
    ECPAY_PREVIEW_TEST_MEMBERS: 'test-member', ECPAY_PREVIEW_PRIOR_ORDER_ID: 'test-prior',
    ECPAY_MERCHANT_ID: gateway.MerchantID, ECPAY_HASH_KEY: 'synthetic-key', ECPAY_HASH_IV: 'synthetic-iv',
    ECPAY_PAYMENT_URL: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_PREVIEW_STAGE_RELAY_URL: 'https://test-relay.trycloudflare.com/' + 'a'.repeat(48),
    ECPAY_RETURN_URL: 'https://' + host + '/api/payments/ecpay/return',
    ECPAY_ORDER_RESULT_URL: 'https://' + host + '/api/payments/ecpay/callback',
    FINANCIAL_LEDGER_DUAL_WRITE: '1',
  });
  const order = {
    id: 'test-order', status: 'payment_pending', merchantId: 'test-shop', paidAt: null as Date | null,
    customerId: 'owner', customer: { customerId: 'test-member' }, idempotencyKey: trialKey('owner', 'test-prior'),
    orderType: 'first', deliveryMode: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0,
  };
  const payment = {
    id: 'test-payment', refillOrderId: order.id, merchantTradeNo: gateway.MerchantTradeNo,
    provider: 'ecpay', purpose: 'refill', amount: 129, status: 'pending', callbackPayload: null,
    createdAt: minutesAgo(age), updatedAt: minutesAgo(age),
  };
  const state = {
    scans: 0, claims: 0, ownerReads: 0, urls: [] as string[], events: [] as number[], audits: [] as string[],
    jobs: [] as { type: string; status: string; jobKey: string }[], response: pending as Record<string, string>,
    duringQuery: async () => {}, failScan: false,
  };
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    state.urls.push(url);
    assert.equal(init.method, 'POST');
    assert.equal((init.body as URLSearchParams).get('MerchantTradeNo'), payment.merchantTradeNo);
    await state.duringQuery();
    return new Response(new URLSearchParams(state.response));
  });
  // Stub every persistence operation. The real gate, signature verification,
  // settlement, financial event and notification enqueue run in memory only.
  function stub(db: object, key: string, value: unknown) {
    const obj = db as Record<string, unknown>;
    const original = obj[key];
    obj[key] = value;
    t.after(() => { obj[key] = original; });
  }
  stub(prisma.refillOrder, 'findUnique', async ({ where }: { where: { id: string } }) => {
    state.ownerReads++;
    assert.equal(where.id, order.id);
    return {
      ...order, merchant: { id: order.merchantId, name: '測試店', merchantId: 'test' },
      appointment: null, payments: [{ ...payment }],
    };
  });
  type Due = {
    provider: string; purpose: string; amount: number; status: string;
    updatedAt: { lte: Date }; createdAt: { lte: Date }; auditLogs: { none: { action: string } };
    refillOrder: { status: string; customer: { customerId: { in: string[] } } };
  };
  stub(prisma.paymentOrder, 'findMany', async ({ where, take }: { where: Due; take: number }) => {
    state.scans++;
    if (state.failScan) throw new Error('test-only-sensitive-data');
    assert.equal(take, 2);
    assert.equal(where.provider, 'ecpay');
    assert.equal(where.purpose, 'refill');
    assert.equal(where.amount, 129);
    assert.deepEqual(where.refillOrder.customer.customerId.in, ['test-member']);
    if (payment.status !== where.status || order.status !== where.refillOrder.status ||
        payment.updatedAt > where.updatedAt.lte || payment.createdAt > where.createdAt.lte ||
        state.audits.includes(where.auditLogs.none.action)) return [];
    return [{ ...payment, refillOrder: structuredClone(order) }];
  });
  type Update = { where: typeof payment; data: { updatedAt: Date } };
  stub(prisma.paymentOrder, 'updateMany', async ({ where, data }: Update) => {
    assert.equal(where.id, payment.id);
    assert.equal(where.merchantTradeNo, payment.merchantTradeNo);
    assert.deepEqual(Object.keys(data), ['updatedAt']);
    if (+where.updatedAt !== +payment.updatedAt || where.status !== payment.status) return { count: 0 };
    state.claims++;
    payment.updatedAt = data.updatedAt;
    return { count: 1 };
  });
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray, value: string) => {
      assert.match(sql.join('?'), /refill_orders.*FOR UPDATE/);
      assert.equal(value, order.id);
      return [{ id: value }];
    },
    paymentOrder: {
      findUnique: async () => ({ ...payment, refillOrder: { ...order } }),
      findFirst: async ({ where }: Update) =>
        where.id === payment.id && where.status === payment.status && +where.updatedAt === +payment.updatedAt
          ? { id: payment.id } : null,
      updateMany: async ({ where, data }: Update) => {
        if (where.id !== payment.id || where.status !== payment.status) return { count: 0 };
        Object.assign(payment, data);
        return { count: 1 };
      },
    },
    refillOrder: { update: async ({ data }: { data: object }) => Object.assign(order, data) },
    financialEvent: {
      findUnique: async () => null,
      create: async ({ data }: { data: { amountTwd: number } }) => {
        state.events.push(data.amountTwd);
        return { id: 'test-event' };
      },
    },
    refillAuditLog: {
      create: async ({ data }: { data: { action: string } }) => state.audits.push(data.action),
    },
    automationJob: { upsert: async ({ create }: { create: typeof state.jobs[number] }) => {
      state.jobs.push(create);
      return { id: 'test-job' };
    } },
  };
  stub(prisma, '$transaction', async (work: (client: typeof tx) => Promise<unknown>) => work(tx));
  return { state, order, payment, stub };
}

function queuedFixture(t: TestContext) {
  const data = fixture(t);
  Object.assign(process.env, {
    VERCEL_DEPLOYMENT_ID: 'dpl_test1', ECPAY_PREVIEW_QUEUE_SECRET: 'test'.repeat(10),
    ECPAY_PREVIEW_UNTIL: String(Date.now() + 3600000),
  });
  const logs: unknown[][] = [];
  const capture = (...args: unknown[]) => { logs.push(args); };
  t.mock.method(console, 'info', capture);
  t.mock.method(console, 'warn', capture);
  const messages: { topic: string; tick: { paymentId: string; due: number; proof: string } }[] = [];
  const schedule = (limit = 4) => schedulePaymentLookups(data.payment.id, async (topic, tick) => {
    if (messages.length >= limit) throw Error('test-only-sensitive-data');
    messages.push({ topic, tick });
  });
  return { ...data, schedule, messages, logs };
}

test('Preview 排程只記錄實際送出的數量，未送出及未通過驗證的訊息不留紀錄', async t => {
  const { schedule, messages, logs } = queuedFixture(t);
  await assert.rejects(schedule(0), /Incomplete payment schedule/);
  assert.deepEqual(logs, []);
  await assert.rejects(schedule(2), /Incomplete payment schedule/);
  const { tick, topic } = messages[0];
  await consumePaymentLookup({ ...tick, paymentId: 'other' }, topic);
  await assert.rejects(consumePaymentLookup(tick, topic), /not due/);
  assert.deepEqual(logs, [['refill-preview: queue scheduled=2']]);
});

for (const mode of ['pending', 'unverified', 'updated', 'skipped', 'error', 'scan-error'] as const) {
  test('Preview 排程只記錄單筆查款結果及可用的預購尾碼 ' + mode, async t => {
    const { state, order, schedule, messages, logs, stub } = queuedFixture(t);
    if (mode === 'updated') state.response = paid;
    if (mode === 'unverified') state.response = { ...paid, TradeAmt: '1' };
    if (mode === 'error') stub(prisma.paymentOrder, 'updateMany', async () => { throw Error('test-only-sensitive-data'); });
    if (mode === 'scan-error') state.failScan = true;
    let now = Date.now() - 615_000;
    t.mock.method(Date, 'now', () => now);
    assert.equal(await schedule(), 4);
    const { tick, topic } = messages[0];
    now = tick.due + 10;
    if (mode === 'skipped') await getRefillOrderForCustomer(order.id, order.customerId);
    assert.deepEqual(logs, [['refill-preview: queue scheduled=4']]);
    const run = consumePaymentLookup(tick, topic);
    if (mode === 'error' || mode === 'scan-error') await assert.rejects(run, /Lookup unavailable/);
    else await run;
    const receipt = mode === 'scan-error' ? 'error' : mode === 'skipped' ? 'skipped queried=0' :
      mode + ' queried=' + (mode === 'error' ? 0 : 1) + ' orderSuffix=rder';
    assert.deepEqual(logs, [['refill-preview: queue scheduled=4'], ['refill-preview: queue outcome=' + receipt]]);
  });
}

test('cron authentication, isolated Preview, card pilot and explicit opt-in all precede reads', async t => {
  const { state } = fixture(t);
  assert.equal((await POST(request(''))).status, 401);
  assert.equal((await POST(request('Bearer wrong'))).status, 401);
  for (const [key, value] of Object.entries({
    APP_ENV: 'production', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'main',
    EXTERNAL_EFFECTS_MODE: 'enabled', ECPAY_PREVIEW_RECONCILE_ENABLED: '', ECPAY_PREVIEW_UNTIL: '0',
    ECPAY_PREVIEW_LIFF_ID: '', ECPAY_PREVIEW_STAGE_ENABLED: '', ECPAY_PREVIEW_TEST_MEMBERS: '',
    ECPAY_PAYMENT_URL: 'https://example.test/checkout', DATABASE_URL: 'postgresql://unknown.invalid/postgres',
    ECPAY_HASH_KEY: '',
  })) {
    const old = process.env[key]!;
    process.env[key] = value;
    assert.equal((await POST(request())).status, 404, key);
    process.env[key] = old;
  }
  delete process.env.CRON_SECRET;
  assert.equal((await POST(request())).status, 401);
  assert.equal(state.scans, 0);
  assert.deepEqual(state.urls, []);
});

test('missing callback after closing LINE settles by signed stage query only, once', async t => {
  const { state, order } = fixture(t);
  state.response = paid;
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, examined: 1, queried: 1, updated: 1, manualReview: 0, errors: 0,
  });
  assert.equal(order.status, 'paid_waiting_return');
  assert.equal(state.ownerReads, 0);
  assert.equal((await handleEcpayCallback(notice)).updated, false);
  await POST(request());
  assert.deepEqual(state.urls, ['https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5']);
  assert.deepEqual(state.events, [129]);
  assert.deepEqual(state.jobs.map(j => j.type), ['line.refill_paid']);
});

test('a callback winning during a delayed query prevents duplicate posting and stale escalation', async t => {
  const { state, order } = fixture(t, 35);
  state.response = paid;
  state.duringQuery = async () => { await handleEcpayCallback(notice); };
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.equal(order.status, 'paid_waiting_return');
  assert.deepEqual(state.events, [129]);
  assert.deepEqual(state.jobs.map(j => j.type), ['line.refill_paid']);
  assert.equal(state.audits.includes('ecpay_query_timeout_requires_review'), false);
});

test('two workers and an owner read race for one cooldown and never reopen the payment', async t => {
  const { state, order } = fixture(t);
  const [, , view] = await Promise.all([
    POST(request()), POST(request()), getRefillOrderForCustomer(order.id, order.customerId),
  ]);
  await POST(request());
  assert.equal(state.claims, 1);
  assert.equal(state.urls.length, 1);
  assert.deepEqual(state.jobs, []);
  assert.equal(view.paymentPending, true);
  assert.equal(view.canPay, false);
  assert.equal(view.canCancel, false);
});

test('young attempts and mismatched pilot members or independent orders cannot be claimed', async t => {
  const { state, payment, order } = fixture(t, 9);
  await POST(request());
  payment.createdAt = payment.updatedAt = minutesAgo(11);
  order.customer.customerId = 'different';
  await POST(request());
  order.customer.customerId = 'test-member';
  order.idempotencyKey = trialKey('other', 'test-prior');
  await POST(request());
  assert.equal(state.claims, 0);
  assert.deepEqual(state.urls, []);
});

test('unverified timeout creates one human review, never a charge, receipt or delivery job', async t => {
  const { state, order, payment } = fixture(t, 31);
  state.response = { ...paid, TradeAmt: '1' };
  const response = await POST(request());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).manualReview, 1);
  payment.updatedAt = minutesAgo(11);
  await POST(request());
  assert.equal(state.urls.length, 1);
  assert.deepEqual(state.events, []);
  assert.deepEqual(state.audits, ['ecpay_query_timeout_requires_review']);
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].status, 'manual_required');
  assert.equal(state.jobs[0].jobKey, 'preview:refill-payment-review:test-payment');
  assert.equal(order.status, 'payment_pending');
  assert.equal(refillPaymentState({ ...order, payments: [payment] }).canPay, false);
});

test('worker failures return a generic error without leaking raw details', async t => {
  const { state } = fixture(t);
  state.failScan = true;
  const response = await POST(request());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false });
  assert.deepEqual(state.urls, []);
});

test('Preview review list is isolated, read-only and hides receipts after a late callback', async t => {
  const { state, order, payment, stub } = fixture(t, 35);
  await POST(request());
  assert.equal(state.jobs[0].status, 'manual_required');
  let reads = 0;
  type Review = {
    where: {
      provider: string; purpose: string; status: string; paidAt: null;
      auditLogs: { some: { action: string; actorType: string; success: boolean } };
      refillOrder: { status: string; paidAt: null; payments: object };
    };
    select: Record<string, boolean>; take: number;
  };
  stub(prisma.paymentOrder, 'findMany', async ({ where, select, take }: Review) => {
    reads++;
    assert.equal(take, 50);
    assert.deepEqual(select, { refillOrderId: true, merchantTradeNo: true, amount: true, createdAt: true });
    assert.equal(where.provider, 'ecpay');
    assert.equal(where.purpose, 'refill');
    assert.equal(where.status, 'pending');
    assert.equal(where.paidAt, null);
    assert.deepEqual(where.refillOrder, {
      status: 'payment_pending', paidAt: null, payments: { none: { status: { in: ['paid', 'duplicate_paid'] } } },
    });
    assert.deepEqual(where.auditLogs.some, { action: state.audits[0], actorType: 'system', success: false });
    if (payment.status !== where.status || order.status !== where.refillOrder.status) return [];
    return [Object.fromEntries(Object.entries(payment).filter(([key]) => Object.hasOwn(select, key)))];
  });
  process.env.VERCEL_ENV = 'production';
  assert.equal(await listPreviewRefillPaymentReviews(), null);
  process.env.VERCEL_ENV = 'preview';
  const database = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgresql://unknown.invalid/postgres';
  assert.equal(await listPreviewRefillPaymentReviews(), null);
  assert.equal(reads, 0);
  process.env.DATABASE_URL = database;
  process.env.ECPAY_PREVIEW_UNTIL = '0';
  const urls = state.urls.length;
  assert.deepEqual(await listPreviewRefillPaymentReviews(), [{
    refillOrderId: order.id, merchantTradeNo: payment.merchantTradeNo, amount: 129, createdAt: payment.createdAt,
  }]);
  assert.equal((await handleEcpayCallback(notice)).updated, true);
  assert.deepEqual(await listPreviewRefillPaymentReviews(), []);
  assert.equal(state.urls.length, urls);
  assert.deepEqual(state.events, [129]);
});
