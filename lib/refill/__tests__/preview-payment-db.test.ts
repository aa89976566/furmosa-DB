import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import targets from '@/config/deployment-targets.json';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';

const enabled = process.env.RF_ISOLATED_PAYMENT_TEST === '1';

test('換罐付款補查以合成交易核對臨時 PostgreSQL 帳本', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
  timeout: 30_000,
}, async t => {
  const saved = process.env;
  assert.ok(saved.CI === 'true' && saved.NODE_ENV === 'test' && saved.APP_ENV === 'test' &&
    saved.EXTERNAL_EFFECTS_MODE === 'disabled' && !saved.VERCEL_ENV);
  assert.ok(saved.DATABASE_URL && saved.DATABASE_URL === saved.DIRECT_URL);
  const local = new URL(saved.DATABASE_URL);
  assert.ok(local.protocol === 'postgresql:' && local.hostname === '127.0.0.1' && local.port &&
    local.username === 'ci' && local.pathname === '/ci' && !local.search && !local.hash);
  assert.ok(!('prisma' in globalThis), 'start this integration suite in its own test process');

  const calls: string[] = [];
  let respond: () => Promise<Response> = async () => new Response(null, { status: 503 });
  const network = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url !== 'https://payment-stage.ecpay.com.tw/Cashier/QueryTradeInfo/V5' ||
        init.method !== 'POST' || !(init.body instanceof URLSearchParams)) throw Error('unexpected request');
    calls.push(init.body.get('MerchantTradeNo') ?? '');
    return respond();
  });
  t.after(() => assert.equal(network.mock.callCount(), calls.length, 'only mocked stage lookups allowed'));

  // The singleton captures the checked loopback datasource explicitly at import.
  // Initialize the actual connection before installing a process-local Preview gate fixture.
  const { prisma } = await import('@/lib/prisma');
  t.after(async () => { process.env = saved; await prisma.$disconnect(); });
  assert.deepEqual(await prisma.$queryRaw`SELECT current_database() AS name, current_user::text AS role`,
    [{ name: 'ci', role: 'ci' }]);
  const { POST } = await import('@/app/api/cron/automation-jobs/refill-payments/route');
  const { processPreviewRefillPayments, listPreviewRefillPaymentReviews, listPreviewRefillPaymentConflicts } =
    await import('@/lib/refill/preview-payment-reconciliation');
  const { trialKey } = await import('@/lib/refill/preview-card');
  const { handleEcpayCallback, reconcileRefillTrade } = await import('@/lib/refill/callback');
  const { getRefillOrderForCustomer } = await import('@/lib/refill/service');
  const key = randomUUID();
  const iv = randomUUID();
  const secret = randomUUID();
  const prior = randomUUID();
  const host = 'isolated-ci.vercel.app';
  const liff = '2011004252-lFGArUGj';
  const merchant = await prisma.merchant.create({ data: { merchantId: randomUUID(), name: '好好寵物美容' } });
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');
  const store = await prisma.store.create({
    data: { name: merchant.name, slug: merchantToStoreSlug(merchant.merchantId), secretToken: randomUUID() },
  });
  const chicken = await prisma.refillFlavour.create({
    data: { code: randomUUID(), name: '菜菜雞', weightGrams: 25,
      stocks: { create: { storeId: store.id, quantity: 30 } } },
  });
  process.env = {
    ...saved, APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: host,
    VERCEL_GIT_COMMIT_REF: 'codex/rf1216', CRON_SECRET: secret,
    ECPAY_PREVIEW_LIFF_ID: liff, LINE_LIFF_ID_REFILL: liff, LINE_LOGIN_CHANNEL_ID: '2011004252',
    ECPAY_PREVIEW_STAGE_ENABLED: 'true', ECPAY_PREVIEW_RECONCILE_ENABLED: 'true',
    ECPAY_PREVIEW_UNTIL: String(Date.now() + 120_000), ECPAY_PREVIEW_PRIOR_ORDER_ID: prior,
    ECPAY_MERCHANT_ID: '3002607', ECPAY_HASH_KEY: key, ECPAY_HASH_IV: iv, FINANCIAL_LEDGER_DUAL_WRITE: '1',
    ECPAY_PAYMENT_URL: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_PREVIEW_STAGE_RELAY_URL: 'https://isolated-ci.trycloudflare.com/' + 'a'.repeat(48),
    ECPAY_RETURN_URL: 'https://' + host + '/api/payments/ecpay/return',
    ECPAY_ORDER_RESULT_URL: 'https://' + host + '/api/payments/ecpay/callback',
  };
  const request = (auth: string = secret) => POST(new Request('https://example.test/api/cron/automation-jobs/refill-payments', {
    method: 'POST', headers: { authorization: 'Bearer ' + auth },
  }));
  assert.equal((await request('invalid')).status, 401);
  assert.equal((await request()).status, 404, 'a loopback deployment cannot activate the pilot');
  assert.equal(await listPreviewRefillPaymentConflicts(), null);
  // In-memory metadata only. No connection is opened using this dummy host or port.
  process.env.DATABASE_URL = 'postgresql://postgres.' + targets.preview.database.projectRef +
    '@isolated-ci.pooler.supabase.com:0/postgres';
  const tick = async () => {
    const res = await request();
    assert.equal(res.status, 200);
    return res.json();
  };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  async function fixture(age: number) {
    const buyer = await prisma.customer.create({
      data: { customerId: randomUUID(), name: 'CI', storeId: merchant.id },
    });
    process.env.ECPAY_PREVIEW_TEST_MEMBERS = buyer.customerId;
    const createdAt = ago(age);
    const trade = 'RF' + randomBytes(8).toString('hex').toUpperCase();
    const order = await prisma.refillOrder.create({
      data: {
        customerId: buyer.id, merchantId: merchant.id, requestedFlavourId: chicken.id,
        status: 'payment_pending', orderType: 'first', deliveryMode: 'first',
        baseAmount: 129, totalAmount: 129, createdAt, idempotencyKey: trialKey(buyer.id, prior),
        payments: { create: { merchantTradeNo: trade, purpose: 'refill', amount: 129, createdAt, updatedAt: createdAt } },
      },
    });
    const data = {
      MerchantID: '3002607', MerchantTradeNo: trade, CustomField1: order.id,
      TradeNo: randomUUID(), TradeAmt: '129', PaymentType: 'Credit_CreditCard',
      PaymentDate: '2026/12/01 13:15:07', SimulatePaid: '0',
    };
    const sign = (extra: Record<string, string>) => {
      const fields = { ...data, ...extra };
      return { ...fields, CheckMacValue: generateCheckMacValue(fields, key, iv) };
    };
    const response = (status: string) => new Response(new URLSearchParams(sign({ TradeStatus: status })));
    const notify = () => handleEcpayCallback(sign({ RtnCode: '1' }));
    const read = () => getRefillOrderForCustomer(order.id, buyer.id);
    const where = { refillOrderId: order.id };
    const jobs = (type: string) => prisma.automationJob.findMany({
      where: { entityId: order.id, type }, select: { status: true, attempts: true },
    });
    const audits = (action: string) => prisma.refillAuditLog.count({ where: { ...where, action } });
    const reviews = async () => (await listPreviewRefillPaymentReviews())?.filter(v => v.refillOrderId === order.id);
    const conflicts = async () => (await listPreviewRefillPaymentConflicts())?.filter(v => v.refillOrderId === order.id);
    const queries = () => calls.filter(no => no === trade).length;
    const check = async (paid: boolean) => {
      const row = await prisma.refillOrder.findUniqueOrThrow({
        where: { id: order.id }, include: { payments: true, financialEvents: true },
      });
      assert.equal(row.status, paid ? 'paid_waiting_return' : 'payment_pending');
      assert.equal(Boolean(row.paidAt), paid);
      assert.equal(row.pointsAwardedAt, null);
      assert.equal(row.deliveredQuantity, null);
      assert.deepEqual(row.payments.map(p => [p.merchantTradeNo, p.amount, p.status]),
        [[trade, 129, paid ? 'paid' : 'pending']]);
      assert.deepEqual(row.financialEvents.map(e => [e.eventType, e.amountTwd, e.merchantId]),
        paid ? [['payment_confirmed', 129, merchant.id]] : []);
      assert.equal(await audits('ecpay_payment_paid'), Number(paid));
      assert.deepEqual(await jobs('line.refill_paid'), paid ? [{ status: 'pending', attempts: 0 }] : []);
    };
    return { order, trade, code: buyer.customerId, read, notify, response, jobs, audits, reviews, queries, check, sign, conflicts };
  }

  await t.test('Preview 未設定試行 LIFF 時讀原單，不降級為一般查款或占用查款間隔', async () => {
    const x = await fixture(15);
    const before = await prisma.paymentOrder.findUniqueOrThrow({ where: { merchantTradeNo: x.trade } });
    const trial = process.env;
    try {
      process.env = { ...trial };
      delete process.env.ECPAY_PREVIEW_LIFF_ID;
      respond = async () => x.response('1');
      assert.equal((await x.read()).status, 'payment_pending');
      assert.equal((await request()).status, 404);
      assert.equal(x.queries(), 0);
      assert.deepEqual(await prisma.paymentOrder.findUniqueOrThrow({ where: { id: before.id } }), before);
      await x.check(false);
    } finally { process.env = trial; }
  });

  await t.test('舊資料不符合試行資格時向後查，並保留每輪最多兩筆及原有冷卻', async () => {
    const invalidKey = await fixture(15);
    const invalidNo = await fixture(14);
    const first = await fixture(13);
    const second = await fixture(12);
    const last = await fixture(11);
    process.env.ECPAY_PREVIEW_TEST_MEMBERS = [invalidKey, invalidNo, first, second, last].map(v => v.code).join(',');
    await prisma.refillOrder.update({
      where: { id: invalidKey.order.id }, data: { idempotencyKey: trialKey('wrong-owner', prior) },
    });
    const bad = await prisma.paymentOrder.update({
      where: { merchantTradeNo: invalidNo.trade }, data: { merchantTradeNo: 'RF-' + randomUUID(), updatedAt: ago(14) },
    });
    const start = calls.length;
    respond = async () => calls.at(-1) === first.trade ? first.response('1') : second.response('1');
    assert.deepEqual(await tick(), { ok: true, examined: 4, queried: 2, updated: 2, manualReview: 0, errors: 0 });
    assert.deepEqual(calls.slice(start), [first.trade, second.trade]);
    await first.check(true);
    await second.check(true);
    await last.check(false);
    respond = async () => last.response('1');
    assert.equal((await tick()).queried, 1);
    assert.deepEqual(calls.slice(start), [first.trade, second.trade, last.trade]);
    await last.check(true);
    await invalidKey.check(false);
    assert.deepEqual(await prisma.paymentOrder.findUnique({ where: { id: bad.id } }), bad);
  });

  await t.test('關閉 LINE 後延遲補查只處理原付款，重送、延遲通知與同店另一筆不重複入帳', async () => {
    const { schedulePaymentLookups, consumePaymentLookup } = await import('../preview-payment-queue');
    const x = await fixture(15);
    const other = await fixture(17);
    const payment = await prisma.paymentOrder.findUniqueOrThrow({ where: { merchantTradeNo: x.trade } });
    const trial = process.env;
    process.env = { ...trial, ECPAY_PREVIEW_TEST_MEMBERS: [x.code, other.code].join(','),
      VERCEL_DEPLOYMENT_ID: 'dpl_test1', ECPAY_PREVIEW_QUEUE_SECRET: randomUUID(),
      ECPAY_PREVIEW_UNTIL: String(Date.now() + 3600000) };
    const messages: { topic: string; tick: { paymentId: string; proof: string; due: number }; delay: number }[] = [];
    const orig = Date.now;
    try {
      assert.equal(await schedulePaymentLookups(payment.id, async (topic, tick, options) => {
        messages.push({ topic, tick, delay: options.delaySeconds });
      }), 4);
      assert.deepEqual(messages.map(x => x.delay), [615, 1230, 1845, 2460]);
      const { topic, tick } = messages[0];
      assert.ok(!JSON.stringify(messages).includes(x.trade));
      await assert.rejects(consumePaymentLookup(tick, topic), /not due/);
      Date.now = () => tick.due + 10;
      await consumePaymentLookup({ ...tick, paymentId: 'other' }, topic);
      await consumePaymentLookup(tick, 'other');
      process.env.VERCEL_DEPLOYMENT_ID = 'dpl_test2';
      await consumePaymentLookup(tick, topic);
      process.env.VERCEL_DEPLOYMENT_ID = 'dpl_test1';
      assert.equal(x.queries(), 0);
      respond = async () => x.response('1');
      await Promise.all([consumePaymentLookup(tick, topic), consumePaymentLookup(tick, topic)]);
      await x.notify();
      Date.now = () => messages[1].tick.due;
      await consumePaymentLookup(messages[1].tick, topic);
      assert.equal(x.queries(), 1);
      assert.equal(other.queries(), 0);
      await x.check(true);
      await other.check(false);
    } finally { Date.now = orig; process.env = trial; }
  });

  await t.test('會員離開後兩次觸發，無需開頁就查到付款，通知重送仍只入帳一次', async () => {
    const x = await fixture(11);
    respond = async () => x.response('1');
    assert.deepEqual(await tick(), { ok: true, examined: 1, queried: 1, updated: 1, manualReview: 0, errors: 0 });
    assert.equal((await tick()).examined, 0);
    assert.equal(x.queries(), 1);
    await x.check(true);
    await Promise.all([x.notify(), x.notify()]);
    await x.check(true);
    assert.deepEqual(await x.reviews(), []);
  });

  await t.test('會員查詢進行時通知先入帳，補查也收到成功仍保留同一筆', async () => {
    const x = await fixture(32);
    respond = async () => {
      await x.notify();
      return x.response('1');
    };
    const view = await x.read();
    assert.equal(view.status, 'paid_waiting_return');
    assert.equal(view.canPay, false);
    assert.deepEqual(await x.jobs('refill.payment_review'), []);
    await x.check(true);
    assert.equal(x.queries(), 1);
  });

  await t.test('背景補查期間會員並行讀取不可再付，成功通知先到，逾時查詢不覆蓋結果', async () => {
    const x = await fixture(35);
    let concurrent: Awaited<ReturnType<typeof x.read>>[] = [];
    respond = async () => {
      concurrent = await Promise.all([x.read(), x.read()]);
      await x.notify();
      return x.response('0');
    };
    const result = await tick();
    assert.equal(x.queries(), 1);
    assert.equal(concurrent.length, 2);
    for (const v of concurrent) assert.deepEqual([v.canPay, v.canCancel, v.paymentPending], [false, false, true]);
    assert.equal(result.manualReview, 0);
    assert.equal((await x.read()).status, 'paid_waiting_return');
    await x.check(true);
    assert.deepEqual(await x.jobs('refill.payment_review'), []);
  });

  await t.test('兩個工作程序同時查無結果只列一筆覆核，遲到通知後移出待核對名單', async () => {
    const x = await fixture(31);
    respond = async () => x.response('0');
    const [a, b] = await Promise.all([tick(), processPreviewRefillPayments()]);
    assert.ok(b);
    assert.equal(a.manualReview + b.manualReview, 1);
    assert.equal(x.queries(), 1);
    await prisma.paymentOrder.update({ where: { merchantTradeNo: x.trade }, data: { updatedAt: ago(11) } });
    assert.equal((await tick()).examined, 0);
    assert.equal(await x.audits('ecpay_query_timeout_requires_review'), 1);
    assert.deepEqual(await x.jobs('refill.payment_review'), [{ status: 'manual_required', attempts: 0 }]);
    assert.equal((await x.reviews())?.length, 1);
    assert.deepEqual(await x.conflicts(), []);
    assert.equal((await x.read()).paymentReview, true);
    await x.check(false);
    await x.notify();
    assert.equal((await x.read()).paymentReview, false);
    await x.check(true);
    assert.deepEqual(await x.reviews(), []);
    assert.equal(x.queries(), 1);
  });

  await t.test('未滿時、未啟用補查、非本次試行會員或舊訂單不會寫入覆核', async () => {
    for (const reason of ['young', 'disabled', 'different-member', 'unrelated-order']) {
      const x = await fixture(reason === 'young' ? 29 : 31);
      respond = async () => x.response('0');
      if (reason === 'disabled') process.env.ECPAY_PREVIEW_RECONCILE_ENABLED = 'false';
      if (reason === 'different-member') process.env.ECPAY_PREVIEW_TEST_MEMBERS = randomUUID();
      if (reason === 'unrelated-order') await prisma.refillOrder.update({
        where: { id: x.order.id }, data: { idempotencyKey: randomUUID() },
      });
      try {
        assert.equal((await x.read()).canPay, false);
        if (reason === 'different-member' || reason === 'unrelated-order') assert.equal(x.queries(), 0, reason);
        assert.equal(await x.audits('ecpay_query_timeout_requires_review'), 0, reason);
        assert.deepEqual(await x.jobs('refill.payment_review'), [], reason);
        await x.check(false);
      } finally {
        process.env.ECPAY_PREVIEW_RECONCILE_ENABLED = 'true';
      }
    }
  });

  await t.test('原單先關閉後收到遲到成功，並行重送不重複列異常，會員不可再付', async () => {
    const x = await fixture(15);
    respond = async () => x.response('10200095');
    assert.equal((await tick()).updated, 1);
    const failed = await x.read();
    assert.equal(failed.status, 'payment_failed');
    assert.equal(failed.canCancel, true);
    assert.equal(failed.canPay, false, 'pilot cannot launch an existing attempt');
    await Promise.all([x.notify(), x.notify()]);
    assert.equal(await x.audits('ecpay_closed_payment_requires_review'), 1);
    const view = await x.read();
    assert.deepEqual([view.canPay, view.canCancel, view.paymentReview], [false, false, true]);
    assert.ok(!JSON.stringify(view).includes(x.trade));
    const { initiateRefillPayment } = await import('@/lib/refill/payment');
    await assert.rejects(initiateRefillPayment({ orderId: x.order.id, customerId: x.order.customerId }),
      { code: 'PAYMENT_PENDING' });
    assert.deepEqual((await x.conflicts())?.map(row => [row.merchantTradeNo, row.amount, row.reason]),
      [[x.trade, 129, '訂單與成功付款不符']]);
    assert.deepEqual(await x.reviews(), []);
    const { cancelUnpaidRefillOrder } = await import('@/lib/refill/service');
    await assert.rejects(cancelUnpaidRefillOrder({ orderId: x.order.id, customerId: x.order.customerId }),
      { code: 'ORDER_CANNOT_BE_CANCELLED' });
    const row = await prisma.refillOrder.findUniqueOrThrow({
      where: { id: x.order.id }, include: { payments: true, financialEvents: true },
    });
    assert.equal(row.status, 'payment_failed');
    assert.deepEqual(row.payments.map(p => p.status), ['failed']);
    assert.deepEqual(row.financialEvents, []);
    assert.deepEqual(await x.jobs('line.refill_paid'), []);
    assert.equal(x.queries(), 1);
    const { createRefillOrder } = await import('@/lib/refill/service');
    delete process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID;
    try {
      const secondPage = await createRefillOrder({
        customerId: x.order.customerId, requestedFlavourId: chicken.id,
        requestedOrderType: 'first', idempotencyKey: randomUUID(),
      });
      assert.equal(secondPage.reused, true);
      assert.equal(secondPage.order.id, x.order.id);
      assert.equal(await prisma.refillOrder.count({ where: { customerId: x.order.customerId } }), 1);
      const oldDraft = await prisma.refillOrder.create({ data: {
        customerId: x.order.customerId, merchantId: merchant.id, requestedFlavourId: chicken.id,
        status: 'draft', orderType: 'first', deliveryMode: 'first', totalAmount: 129, baseAmount: 129,
      } });
      const stale = await getRefillOrderForCustomer(oldDraft.id, x.order.customerId);
      assert.equal(stale.canPay, false);
      assert.equal(stale.paymentReview, true);
      await assert.rejects(initiateRefillPayment({ orderId: oldDraft.id, customerId: x.order.customerId }),
        { code: 'PAYMENT_PENDING' });
      assert.equal(await prisma.paymentOrder.count({ where: { refillOrderId: oldDraft.id } }), 0);
    } finally { process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = prior; }
  });

  for (const closed of ['cancelled', 'expired']) {
    await t.test(closed + ' 後才收到遲到成功，開啟同款及舊分頁都不再次付款', async () => {
      const { memberPreorders } = await import('@/lib/refill/member-preorders');
      const { cancelUnpaidRefillOrder, createRefillOrder } = await import('@/lib/refill/service');
      const { initiateRefillPayment } = await import('@/lib/refill/payment');
      const x = await fixture(15);
      const customerId = x.order.customerId;
      respond = async () => x.response('10200095');
      assert.equal((await tick()).updated, 1);
      if (closed === 'cancelled') await cancelUnpaidRefillOrder({ orderId: x.order.id, customerId });
      else await prisma.refillOrder.update({ where: { id: x.order.id }, data: { status: closed } });
      assert.deepEqual((await memberPreorders(customerId, 'open')).orders, []);
      // An ordinary closed order without an exception still permits a fresh draft.
      delete process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID;
      const { order: draft, reused } = await createRefillOrder({
        customerId, requestedFlavourId: chicken.id, requestedOrderType: 'first', idempotencyKey: randomUUID(),
      }).finally(() => { process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = prior; });
      assert.equal(reused, false);
      await Promise.all([x.notify(), x.notify()]);
      assert.equal(await x.audits('ecpay_closed_payment_requires_review'), 1);
      const open = await memberPreorders(customerId, 'open');
      assert.deepEqual(open.orders.filter(row => row.id === x.order.id).map(row => row.statusLabel), ['付款待核對，請勿再付']);
      assert.equal(open.orders.find(row => row.id === draft.id)?.statusLabel, '付款待核對，請勿再付');
      assert.ok(!JSON.stringify(open).includes(x.trade));
      const view = await x.read();
      assert.deepEqual([view.status, view.canPay, view.canCancel, view.paymentReview], [closed, false, false, true]);
      delete process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID;
      try {
        const same = await createRefillOrder({
          customerId, requestedFlavourId: chicken.id, requestedOrderType: 'first', idempotencyKey: randomUUID(),
        });
        assert.deepEqual([same.reused, same.order.id], [true, x.order.id]);
        assert.equal((await getRefillOrderForCustomer(draft.id, customerId)).canPay, false);
        await assert.rejects(initiateRefillPayment({ orderId: draft.id, customerId }), { code: 'PAYMENT_PENDING' });
        assert.equal(await prisma.paymentOrder.count({ where: { refillOrderId: draft.id } }), 0);
      } finally { process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = prior; }
      assert.equal(await prisma.financialEvent.count({ where: { refillOrderId: x.order.id } }), 0);
      assert.deepEqual(await x.jobs('line.refill_paid'), []);
      assert.equal(x.queries(), 1);
    });
  }

  await t.test('重複主款與 POS 補款交錯，不再向會員收費，也不將原領取資格轉為待補款', async () => {
    const { markMissingContainer, listMerchantRefillOrders } = await import('@/lib/refill/merchant');
    for (const before of [true, false]) {
      const x = await fixture(15);
      await prisma.refillOrder.update({
        where: { id: x.order.id },
        data: {
          orderType: 'exchange', deliveryMode: 'exchange', baseAmount: 99, totalAmount: 99,
          payments: { update: { where: { merchantTradeNo: x.trade }, data: { amount: 99 } } },
        },
      });
      const second = 'RF' + randomBytes(8).toString('hex').toUpperCase();
      await prisma.paymentOrder.create({ data: {
        refillOrderId: x.order.id, purpose: 'refill', amount: 99, merchantTradeNo: second,
      } });
      await handleEcpayCallback(x.sign({ TradeAmt: '99', RtnCode: '1' }));
      const extra = () => markMissingContainer({
        merchantId: merchant.id, orderId: x.order.id, actorId: 'ci', choice: 'topup',
      });
      if (!before) await extra();
      await handleEcpayCallback(x.sign({
        TradeAmt: '99', RtnCode: '1', MerchantTradeNo: second, TradeNo: randomUUID(),
      }));
      if (before) await assert.rejects(extra(), { code: 'PAYMENT_PENDING' });
      const view = await x.read();
      assert.equal(view.status, before ? 'paid_waiting_return' : 'awaiting_extra_payment');
      assert.equal(view.paymentReview, true);
      assert.equal(view.canPay, false);
      assert.equal(view.totalAmount, 99);
      const pos = (await listMerchantRefillOrders(merchant.id, 'paid_open')).find(o => o.id === x.order.id);
      assert.equal(pos?.collectionNotice, 'review');
      assert.doesNotMatch(JSON.stringify(pos), /auditLogs|payments|callbackPayload|TradeNo/);
      assert.deepEqual(await listMerchantRefillOrders('other-store', 'paid_open'), []);
      assert.equal(await prisma.paymentOrder.count({
        where: { refillOrderId: x.order.id, purpose: 'extra_topup' },
      }), 0);
    }
  });

  await t.test('補差額釋放自己的原罐一次，保留下次領取、失敗、其他訂單占用均不解除', async sub => {
    const { markMissingContainer, listMerchantRefillOrders } = await import('@/lib/refill/merchant');
    const { refillJarReservationWhere } = await import('@/lib/refill/service');
    for (const kind of ['used', 'issued', 'other order', 'other member', 'returned'] as const) {
      const x = await fixture(15);
      const other = await fixture(15);
      const row = x.order;
      const serial = String(80000000 + ['used', 'issued', 'other order', 'other member', 'returned'].indexOf(kind));
      const eligible = kind === 'used' || kind === 'issued';
      const original = await prisma.jarCode.create({ data: {
        code: serial, status: kind === 'issued' || kind === 'returned' ? kind : 'used',
        returnedAt: kind === 'returned' ? new Date() : null,
        redeemedByCustomerId: kind === 'other member' ? other.order.customerId : row.customerId,
        lockedByRefillOrderId: kind === 'other order' ? other.order.id : row.id,
      } });
      const readJar = () => prisma.jarCode.findUniqueOrThrow({ where: { id: original.id } });
      await prisma.refillOrder.update({
        where: { id: row.id },
        data: {
          oldContainerSerial: serial, orderType: 'exchange', deliveryMode: 'exchange', baseAmount: 99, totalAmount: 99,
          payments: { update: { where: { merchantTradeNo: x.trade }, data: { amount: 99 } } },
        },
      });
      await handleEcpayCallback(x.sign({ TradeAmt: '99', RtnCode: '1' }));
      const info = { orderId: row.id, merchantId: merchant.id, actorId: 'ci' };
      await markMissingContainer({ ...info, choice: 'keep' });
      assert.deepEqual(await readJar(), original);
      await markMissingContainer({ ...info, choice: 'topup' });
      assert.deepEqual(await readJar(), original);
      const extra = async (result: string) => {
        const trade = 'RF' + randomBytes(8).toString('hex').toUpperCase();
        await prisma.paymentOrder.create({ data: {
          refillOrderId: row.id, merchantTradeNo: trade, purpose: 'extra_topup', amount: 30,
        } });
        const params = { MerchantTradeNo: trade, TradeNo: randomUUID(), TradeAmt: '30' };
        if (result === '1' && kind === 'issued') {
          respond = async () => new Response(new URLSearchParams(x.sign({ ...params, TradeStatus: '1' })));
          assert.equal((await reconcileRefillTrade({ merchantTradeNo: trade, amount: 30, orderId: row.id })).updated, true);
          assert.equal(calls.filter(no => no === trade).length, 1);
        }
        return (code = result) => handleEcpayCallback(x.sign({ ...params, RtnCode: code }));
      };
      const notice = async () => (await listMerchantRefillOrders(merchant.id, 'paid_open')).find(o => o.id === row.id)?.collectionNotice;
      assert.equal(await notice(), 'restricted', 'pilot only allows a new first jar');
      const restricted = await x.read();
      assert.equal(restricted.canPay, false);
      assert.equal(restricted.extraPaymentRestricted, true);
      const failed = await extra('10100251');
      assert.equal(await notice(), 'confirming');
      assert.equal((await failed()).reason, 'failed');
      assert.deepEqual(await readJar(), original);
      const success = await extra('1');
      assert.equal((await Promise.all([success(), success()])).filter(v => v.updated).length, kind === 'issued' ? 0 : 1);
      const paid = await prisma.refillOrder.findUniqueOrThrow({ where: { id: row.id }, include: { financialEvents: true } });
      assert.deepEqual([paid.orderType, paid.deliveryMode, paid.totalAmount, paid.extraAmount, paid.oldContainerReturnedAt, paid.pointsAwardedAt],
        ['exchange', 'first', 129, 30, null, null]);
      assert.deepEqual(paid.financialEvents.map(e => e.amountTwd).sort((a, b) => a - b), [30, 99]);
      assert.deepEqual(await prisma.automationJob.findMany({
        where: { type: 'line.refill_paid', entityId: row.id },
        select: { jobKey: true, payload: true, attempts: true }, orderBy: { jobKey: 'asc' },
      }), [
        { jobKey: 'line:refill-paid:' + row.id, payload: { refillOrderId: row.id }, attempts: 0 },
        { jobKey: 'line:refill-topup:' + row.id, payload: { refillOrderId: row.id, purpose: 'extra_topup' }, attempts: 0 },
      ]);
      assert.deepEqual(await readJar(), eligible ? { ...original, lockedByRefillOrderId: null } : original);
      assert.equal(paid.oldContainerSerial, eligible ? null : serial);
      assert.equal(await notice(), null, 'paid top-up must not show a collection instruction');
      const action = eligible ? 'topup_released_old_jar' : 'topup_reservation_requires_review';
      assert.equal(await x.audits(action), 1);
      assert.equal(await prisma.jarCode.count({ where: { code: serial, ...refillJarReservationWhere(row.customerId) } }), eligible ? 1 : 0);
      if (eligible) {
        await prisma.jarCode.update({ where: { id: original.id }, data: { lockedByRefillOrderId: other.order.id } });
        assert.equal((await success()).updated, false);
        assert.equal((await readJar()).lockedByRefillOrderId, other.order.id);
        assert.equal(await x.audits(action), 1);
        if (kind === 'used') await sub.test('舊補款遲到成功只列一次覆核，不再解罐、收款或發更正通知', async () => {
          const reservation = await readJar();
          await Promise.all([failed('1'), failed('1'), success()]);
          assert.equal(await x.audits('ecpay_duplicate_payment_requires_refund'), 1);
          assert.deepEqual((await x.conflicts())?.map(item => [item.purpose, item.amount, item.reason]),
            [['extra_topup', 30, '同筆預購有第二筆成功款']]);
          assert.equal(await notice(), 'review');
          const view = await x.read();
          assert.deepEqual([view.status, view.deliveryMode, view.totalAmount, view.paymentReview, view.canPay],
            ['paid_waiting_return', 'first', 129, true, false]);
          assert.equal(await x.audits(action), 1);
          assert.deepEqual(await readJar(), reservation);
          assert.equal((await x.jobs('line.refill_paid')).length, 2);
          assert.deepEqual((await prisma.financialEvent.findMany({
            where: { refillOrderId: row.id }, select: { amountTwd: true }, orderBy: { amountTwd: 'asc' },
          })).map(event => event.amountTwd), [30, 99]);
        });
      }
    }
  });

  await t.test('遲到款先進覆核，跨月另一筆入帳，原通知重送仍只在第一個月列一次', async sub => {
    const { loadStoreLedgerPageData } = await import('@/lib/pos/load-store-ledger');
    const x = await fixture(15);
    const refillOrderId = x.order.id;
    const second = 'RF' + randomBytes(8).toString('hex').toUpperCase();
    await prisma.paymentOrder.create({ data: {
      refillOrderId, purpose: 'refill', amount: 129, merchantTradeNo: second,
    } });
    await handleEcpayCallback(x.sign({ RtnCode: '0' }));
    await x.notify();
    const [original] = (await x.conflicts())!;
    assert.equal(original.reason, '訂單與成功付款不符');
    const taipei = new Date(original.occurredAt.getTime() + 8 * 3600000);
    const start = (offset: number) => Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth() + offset, 1, -8);
    const page = (offset: number, merchantId = merchant.id) => loadStoreLedgerPageData({
      merchantId, periodStart: new Date(start(offset)), periodEnd: new Date(start(offset + 1) - 1),
    });
    sub.mock.timers.enable({ apis: ['Date'], now: start(1) });
    try {
      const paid = x.sign({ MerchantTradeNo: second, TradeNo: randomUUID(), RtnCode: '1' });
      assert.equal((await handleEcpayCallback(paid)).updated, true);
      await Promise.all([x.notify(), x.notify()]);
    } finally { sub.mock.timers.reset(); }
    assert.deepEqual((await x.conflicts())?.map(r => [r.reason, r.occurredAt]),
      [['同筆預購有第二筆成功款', original.occurredAt]]);
    const prev = await page(0), next = await page(1);
    const rows = (p: typeof prev) => p.entries.filter(e => e.relatedOrderId === refillOrderId);
    assert.deepEqual(rows(prev).map(r => [r.statusLabel, r.occurredAt, r.included]),
      [['付款待核對', original.occurredAt.toISOString(), false]]);
    assert.equal(rows(next).length, 1);
    assert.equal(rows(next)[0].amount, 129);
    assert.notEqual(rows(next)[0].statusLabel, '付款待核對');
    for (const data of [prev, next]) {
      assert.equal(data.summary.storeOwesFurmosa, 0);
      assert.equal(data.summary.furmosaOwesStore, 0);
    }
    const other = await prisma.merchant.create({ data: { merchantId: randomUUID(), name: '合成其他店' } });
    assert.deepEqual(rows(await page(0, other.id)), []);
    assert.deepEqual(rows(await page(1, other.id)), []);
    assert.equal(await x.audits('ecpay_duplicate_payment_requires_refund'), 1);
    const receipts = await prisma.financialEvent.findMany({ where: { refillOrderId } });
    assert.deepEqual(receipts.map(r => [r.amountTwd, r.occurredAt]), [[129, new Date(start(1))]]);
  });

  await t.test('同單兩次成功只有一筆入帳，第二筆獨立列示，重送仍保留原領取資格', async () => {
    const x = await fixture(15);
    const otherTrade = 'RF' + randomBytes(8).toString('hex').toUpperCase();
    await prisma.paymentOrder.create({ data: {
      refillOrderId: x.order.id, purpose: 'refill', amount: 129, merchantTradeNo: otherTrade,
    } });
    await x.notify();
    const second = x.sign({ MerchantTradeNo: otherTrade, TradeNo: randomUUID(), RtnCode: '1' });
    await Promise.all([handleEcpayCallback(second), handleEcpayCallback(second), x.notify()]);
    assert.equal(await x.audits('ecpay_payment_paid'), 1);
    assert.equal(await x.audits('ecpay_duplicate_payment_requires_refund'), 1);
    assert.deepEqual((await x.conflicts())?.map(row => [row.merchantTradeNo, row.amount, row.reason]),
      [[otherTrade, 129, '同筆預購有第二筆成功款']]);
    assert.deepEqual(await x.reviews(), []);
    const view = await x.read();
    assert.deepEqual([view.status, view.paymentReview, view.canPay], ['paid_waiting_return', true, false]);
    assert.ok(!JSON.stringify(view).includes(otherTrade));
    const where = { refillOrderId: x.order.id };
    assert.deepEqual((await prisma.financialEvent.findMany({ where })).map(e => e.amountTwd), [129]);
    assert.equal(await prisma.paymentOrder.count({ where: { ...where, status: 'paid' } }), 1);
    assert.equal(await prisma.paymentOrder.count({ where: { ...where, status: 'duplicate_paid' } }), 1);
    assert.deepEqual(await x.jobs('line.refill_paid'), [{ status: 'pending', attempts: 0 }]);
    assert.equal(x.queries(), 0);
  });

  await t.test('滿 30 分鐘由會員先查詢，後續排程受冷卻限制仍須列入覆核', async () => {
    const x = await fixture(31);
    respond = async () => x.response('0');
    const view = await x.read();
    assert.deepEqual([view.paymentPending, view.canPay, view.canCancel], [true, false, false]);
    assert.equal((await tick()).queried, 0);
    assert.equal(x.queries(), 1);
    assert.equal((await x.reviews())?.length, 1);
    await prisma.paymentOrder.update({ where: { merchantTradeNo: x.trade }, data: { updatedAt: ago(11) } });
    await Promise.all([x.read(), x.read(), tick()]);
    assert.equal(x.queries(), 1, 'manual review only reads local state');
    assert.equal(await x.audits('ecpay_query_timeout_requires_review'), 1);
    assert.deepEqual(await x.jobs('refill.payment_review'), [{ status: 'manual_required', attempts: 0 }]);
    await x.check(false);
  });
});
