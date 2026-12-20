import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { prisma } from '@/lib/prisma';
import { handleEcpayCallback, parseEcpayFormBody, reconcileRefillTrade } from '@/lib/refill/callback';

const config = {
  APP_ENV: 'production',
  VERCEL_ENV: '',
  ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
  EXTERNAL_EFFECTS_MODE: 'enabled',
  NEXT_PUBLIC_APP_URL: 'https://example.test',
  ECPAY_MERCHANT_ID: 'test-merchant',
  ECPAY_HASH_KEY: 'synthetic-key',
  ECPAY_HASH_IV: 'synthetic-iv',
  FINANCIAL_LEDGER_DUAL_WRITE: '1',
};

const fields = {
  MerchantID: 'test-merchant', MerchantTradeNo: 'RF123', CustomField1: 'order-1',
  TradeNo: 'gateway-1', TradeAmt: '129', PaymentType: 'Credit_CreditCard',
};
function signed(params: Record<string, string>) {
  return { ...params, CheckMacValue: generateCheckMacValue(params, config.ECPAY_HASH_KEY, config.ECPAY_HASH_IV) };
}
function notice(overrides: Record<string, string> = {}) {
  return signed({ ...fields, SimulatePaid: '0', RtnCode: '1', ...overrides });
}

// In-memory transaction boundaries only. The handler, MAC, audit, financial event and
// notification enqueue code all run, with delivery and outgoing requests disabled.
function fixture(t: TestContext) {
  const environment = Object.entries(config).map(([key]) => [key, process.env[key]] as const);
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of environment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const order = {
    id: 'order-1', merchantId: 'shop-1', status: 'payment_pending', deliveryMode: 'first',
    orderType: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0, paidAt: null as Date | null,
  };
  const payment = {
    id: 'p1', merchantTradeNo: 'RF123', refillOrderId: order.id, provider: 'ecpay',
    amount: 129, purpose: 'refill', status: 'pending', providerTradeNo: null as string | null,
    callbackPayload: null as Record<string, string> | null,
  };
  const payments = [payment];
  const log = { audit: [] as string[], events: [] as number[], jobs: [] as string[], locks: [] as string[] };
  type Where = Record<string, string | number | { not: string }>;
  const matches = (p: object, where: Where) => Object.entries(where).every(([key, filter]) => {
    const field = (p as Record<string, string>)[key];
    return typeof filter === 'object' ? field !== filter.not : field === filter;
  });
  type Update = { where: Where; data: Record<string, unknown> };
  const paymentOrder = {
    findUnique: async ({ where }: { where: Where }) => {
      const row = payments.find(p => matches(p, where));
      return row && { ...row, refillOrder: { ...order } };
    },
    findFirst: async ({ where }: { where: Where }) => payments.find(p => matches(p, where)),
    findMany: async ({ where }: { where: Where }) => payments.filter(p => matches(p, where)),
    update: async ({ where, data }: Update) => Object.assign(payments.find(p => matches(p, where))!, data),
    updateMany: async ({ where, data }: Update) => {
      hooks.beforeClaim();
      const rows = payments.filter(p => matches(p, where));
      rows.forEach(row => Object.assign(row, data));
      return { count: rows.length };
    },
  };
  const refillAuditLog = {
    create: async ({ data }: { data: { action: string } }) => log.audit.push(data.action),
    findFirst: async ({ where }: { where: { action: string } }) =>
      log.audit.includes(where.action) ? { id: 'existing' } : null,
  };
  const tx = {
    paymentOrder, refillAuditLog,
    refillOrder: { update: async ({ where, data }: Update) => {
      assert.ok(matches(order, where));
      return Object.assign(order, data);
    } },
    financialEvent: {
      findUnique: async () => null,
      create: async ({ data }: { data: { amountTwd: number } }) => {
        log.events.push(data.amountTwd);
        return { id: 'event-1' };
      },
    },
    automationJob: { upsert: async ({ create }: { create: { jobKey: string } }) => {
      log.jobs.push(create.jobKey);
      return { id: 'job-1' };
    } },
  };
  // Each test can model a concurrent state change just before the order row lock is granted.
  const hooks = { beforeLock: () => {}, beforeClaim: () => {}, response: null as Record<string, string> | null };
  const deadlines: number[] = [];
  const transaction = async (fn: (db: unknown) => Promise<unknown>, options?: { timeout?: number }) => {
    deadlines.push(options?.timeout ?? 5_000);
    return fn({
      ...tx,
      $queryRaw: async (sql: TemplateStringsArray, value: string) => {
        if (/refill_orders.*FOR UPDATE/is.test(sql.join('?'))) {
          log.locks.push(value);
          hooks.beforeLock();
        }
        return [];
      },
    });
  };
  const patch = (db: object, key: string, value: unknown) => {
    const target = db as Record<string, unknown>;
    const original = target[key];
    target[key] = value;
    t.after(() => { target[key] = original; });
  };
  patch(prisma, '$transaction', transaction);
  patch(prisma.paymentOrder, 'findUnique', paymentOrder.findUnique);
  patch(prisma.refillAuditLog, 'create', refillAuditLog.create);
  patch(prisma.automationJob, 'updateMany', async () => ({ count: 0 }));
  t.mock.method(globalThis, 'fetch', async () => {
    if (!hooks.response) throw new Error('No external requests in callback tests');
    return new Response(new URLSearchParams(hooks.response));
  });
  return { order, payment, payments, log, hooks, deadlines };
}

test('slow settlement has headroom beyond the observed 5226ms and a replay posts only once', async t => {
  const { deadlines, log, order } = fixture(t);
  const first = await handleEcpayCallback(notice({}));
  const replay = await handleEcpayCallback(notice({}));
  assert.equal(first.ack, '1|OK');
  assert.equal(replay.ack, '1|OK');
  assert.equal(deadlines.length, 2);
  assert.ok(deadlines.every(ms => ms >= 10_000 && ms <= 20_000));
  assert.equal(order.status, 'paid_waiting_return');
  assert.deepEqual(log.events, [129]);
  assert.deepEqual(log.jobs, ['line:refill-paid:order-1']);
});

for (const [name, overrides] of Object.entries<Record<string, string>>({
  'wrong merchant': { MerchantID: 'wrong' },
  'missing original order': { CustomField1: '' },
  'wrong original order': { CustomField1: 'order-2' },
  'missing gateway trade number': { TradeNo: ' ' },
  'simulated payment': { SimulatePaid: '1' },
  'missing simulation flag': { SimulatePaid: '', TradeStatus: '1' },
  'non-integer amount': { TradeAmt: '1.29e2' },
  'wrong failure amount': { RtnCode: '0', TradeAmt: '99' },
  'wrong failure merchant': { RtnCode: '0', MerchantID: 'wrong' },
  'simulated failure': { RtnCode: '0', SimulatePaid: '1' },
  'unknown result': { RtnCode: '99999999' },
})) {
  test('no order or payment transition for ' + name, async t => {
    const { order, payment, log } = fixture(t);
    await handleEcpayCallback(notice(overrides));
    assert.equal(payment.status, 'pending');
    assert.equal(order.status, 'payment_pending');
    assert.deepEqual(log.events, []);
    assert.deepEqual(log.jobs, []);
    assert.ok(!log.audit.includes('ecpay_payment_failed'));
  });
}

test('tampered or ambiguous form data cannot settle an order', async t => {
  const { payment } = fixture(t);
  const tampered = { ...notice({ RtnCode: '0' }), RtnCode: '1' };
  assert.equal((await handleEcpayCallback(tampered)).reason, 'mac');
  const body = 'TradeAmt=1&' + new URLSearchParams(notice());
  await handleEcpayCallback(parseEcpayFormBody(body));
  assert.equal(payment.status, 'pending');
});

test('a valid signature cannot override the stored provider, gateway trade or order amount', async t => {
  const { payment, order, log } = fixture(t);
  payment.provider = 'other';
  await handleEcpayCallback(notice());
  assert.equal(payment.status, 'pending');
  payment.provider = 'ecpay';
  payment.providerTradeNo = 'gateway-2';
  await handleEcpayCallback(notice());
  assert.equal(payment.status, 'pending');
  payment.providerTradeNo = null;
  order.baseAmount = 99;
  await handleEcpayCallback(notice());
  assert.equal(payment.status, 'pending');
  assert.deepEqual(log.jobs, []);
});

test('pending → successful → repeated or late failure settles exactly once', async t => {
  const { payment, order, log } = fixture(t);
  await handleEcpayCallback(notice({ RtnCode: '10300066' }));
  assert.equal(payment.status, 'pending');
  assert.equal(payment.providerTradeNo, 'gateway-1');
  assert.equal(order.status, 'payment_pending');
  assert.deepEqual(log.events, []);
  await handleEcpayCallback(notice({ TradeNo: 'other' }));
  assert.equal(payment.status, 'pending');
  const paid = notice({ card6no: 'private', eci: '05', gwsr: '42' });
  await Promise.all([handleEcpayCallback(paid), handleEcpayCallback(paid)]);
  await handleEcpayCallback(notice({ RtnCode: '0' }));
  assert.equal(order.status, 'paid_waiting_return');
  assert.equal(payment.status, 'paid');
  assert.equal(payment.callbackPayload?.card6no, undefined);
  assert.equal(payment.callbackPayload?.CheckMacValue, undefined);
  assert.equal(payment.callbackPayload?.eci, '05');
  assert.equal(payment.callbackPayload?.gwsr, '42');
  assert.deepEqual(log.events, [129]);
  assert.deepEqual(log.jobs, ['line:refill-paid:order-1']);
  assert.equal(log.audit.filter(a => a === 'ecpay_payment_paid').length, 1);
  assert.ok(!log.audit.includes('ecpay_payment_failed'));
});

test('a prior release that misclassified 10300066 can still settle, but a closed attempt cannot', async t => {
  const { order, payment, log } = fixture(t);
  payment.status = 'failed';
  order.status = 'payment_failed';
  payment.callbackPayload = { TradeStatus: '10200095' };
  await handleEcpayCallback(notice());
  assert.equal(order.status, 'payment_failed');
  payment.callbackPayload = { RtnCode: '10300066' };
  await handleEcpayCallback(notice());
  assert.equal(order.status, 'paid_waiting_return');
  assert.deepEqual(log.events, [129]);
});

test('repeated failure is acknowledged but has only one effect', async t => {
  const { order, payment, log } = fixture(t);
  const failure = notice({ RtnCode: '0' });
  await Promise.all([handleEcpayCallback(failure), handleEcpayCallback(failure)]);
  assert.equal((await handleEcpayCallback(failure)).updated, false);
  assert.equal(order.status, 'payment_failed');
  assert.equal(payment.status, 'failed');
  assert.equal(log.audit.filter(a => a === 'ecpay_payment_failed').length, 1);
  assert.deepEqual(log.events, []);
});

for (const status of ['pending', 'paid', 'failed']) {
  test('late failure cannot override a second ' + status + ' attempt (legacy 10300066 if failed)', async t => {
    const { order, payment, payments } = fixture(t);
    payments.push({ ...payment, id: 'p2', merchantTradeNo: 'RF234', status, callbackPayload: { RtnCode: '10300066' } });
    await handleEcpayCallback(notice({ RtnCode: '0' }));
    assert.equal(payment.status, 'failed');
    assert.equal(order.status, 'payment_pending');
  });
}

test('late failure reads the winner after locking the original order', async t => {
  const { order, payment, hooks, log } = fixture(t);
  hooks.beforeLock = () => { order.status = 'paid_waiting_return'; payment.status = 'paid'; };
  await handleEcpayCallback(notice({ RtnCode: '0' }));
  assert.deepEqual(log.locks, ['order-1']);
  assert.equal(payment.status, 'paid');
  assert.equal(order.status, 'paid_waiting_return');
  assert.ok(!log.audit.includes('ecpay_payment_failed'));
});

test('a second successful charge is flagged once for refund without additional credit', async t => {
  const { payment, payments, log } = fixture(t);
  payments.push({ ...payment, id: 'p2', merchantTradeNo: 'RF234', status: 'paid' });
  await handleEcpayCallback(notice());
  await handleEcpayCallback(notice());
  assert.equal(payment.status, 'duplicate_paid');
  assert.equal(log.audit.filter(a => a === 'ecpay_duplicate_payment_requires_refund').length, 1);
  assert.deepEqual(log.events, []);
  assert.deepEqual(log.jobs, []);
});

test('a cancelled order cannot receive a paid event or a pickup notification', async t => {
  const { order, log } = fixture(t);
  order.status = 'cancelled';
  await handleEcpayCallback(notice());
  await handleEcpayCallback(notice());
  assert.deepEqual(log.audit, ['ecpay_order_requires_review']);
  assert.equal(order.status, 'cancelled');
  assert.deepEqual(log.events, []);
  assert.deepEqual(log.jobs, []);
});

test('a top-up settles NT$30 only and preserves the initial NT$99 payment', async t => {
  const { order, payment, payments, log } = fixture(t);
  Object.assign(order, { status: 'awaiting_extra_payment', orderType: 'exchange', deliveryMode: 'exchange',
    paidAt: new Date(), baseAmount: 99, totalAmount: 99 });
  payments.push({ ...payment, id: 'base', merchantTradeNo: 'RF234', amount: 99, status: 'paid' });
  Object.assign(payment, { purpose: 'extra_topup', amount: 30, merchantTradeNo: 'XT123' });
  await handleEcpayCallback(notice({ MerchantTradeNo: 'XT123', TradeAmt: '30' }));
  assert.equal(order.status, 'paid_waiting_return');
  assert.equal(order.totalAmount, 129);
  assert.equal(order.extraAmount, 30);
  assert.equal(order.deliveryMode, 'first');
  assert.deepEqual(log.events, [30]);
});

test('a top-up requires an already paid exchange, even when the amount matches', async t => {
  const { order, payment, log } = fixture(t);
  order.status = 'awaiting_extra_payment';
  Object.assign(payment, { purpose: 'extra_topup', amount: 30, merchantTradeNo: 'XT123' });
  await handleEcpayCallback(notice({ MerchantTradeNo: 'XT123', TradeAmt: '30' }));
  assert.equal(order.status, 'awaiting_extra_payment');
  assert.equal(payment.status, 'pending');
  assert.deepEqual(log.events, []);
});

test('a confirmed card decline is a terminal result', async t => {
  const { order, payment } = fixture(t);
  await handleEcpayCallback(notice({ RtnCode: '10100248' }));
  assert.equal(payment.status, 'failed');
  assert.equal(order.status, 'payment_failed');
});

test('a top-up requires a confirmed NT$99 payment, not just a timestamp', async t => {
  const { order, payment, log } = fixture(t);
  Object.assign(order, { status: 'awaiting_extra_payment', orderType: 'exchange', deliveryMode: 'exchange',
    paidAt: new Date(), baseAmount: 99, totalAmount: 99 });
  Object.assign(payment, { purpose: 'extra_topup', amount: 30, merchantTradeNo: 'XT123' });
  await handleEcpayCallback(notice({ MerchantTradeNo: 'XT123', TradeAmt: '30' }));
  assert.equal(order.status, 'awaiting_extra_payment');
  assert.equal(payment.status, 'pending');
  assert.deepEqual(log.events, []);
});

test('the paid index winner is re-read under lock and only the other charge is flagged', async t => {
  const { payment, payments, hooks, log } = fixture(t);
  hooks.beforeClaim = () => {
    hooks.beforeClaim = () => {};
    payments.push({ ...payment, id: 'p2', merchantTradeNo: 'RF234', status: 'paid' });
    throw Object.assign(new Error('paid-only index'), { code: 'P2002' });
  };
  await handleEcpayCallback(notice());
  assert.equal(payment.status, 'duplicate_paid');
  assert.deepEqual(log.locks, ['order-1', 'order-1']);
  assert.deepEqual(log.audit, ['ecpay_duplicate_payment_requires_refund']);
  assert.deepEqual(log.events, []);
  assert.deepEqual(log.jobs, []);
});

const input = { merchantTradeNo: 'RF123', orderId: 'order-1', amount: 129 };
const query = { ...fields, TradeStatus: '1', PaymentDate: '2026/12/01 13:15:07' };

for (const PaymentType of ['Credit_CreditCard', 'TWQR_OPAY']) {
  test('verified ' + PaymentType + ' query and delayed callback settle just once', async t => {
    const { order, payment, hooks, log } = fixture(t);
    hooks.response = signed({ ...query, PaymentType });
    const result = await reconcileRefillTrade(input);
    assert.equal(result.updated, true);
    assert.equal(payment.callbackPayload?.TradeStatus, '1');
    assert.equal(payment.callbackPayload?.RtnCode, undefined);
    assert.equal((await handleEcpayCallback(notice({ PaymentType }))).updated, false);
    assert.equal(order.status, 'paid_waiting_return');
    assert.deepEqual(log.events, [129]);
    assert.deepEqual(log.jobs, ['line:refill-paid:order-1']);
  });
}

test('inconclusive, offline, simulated or invalid queries cannot grant pickup or release a retry', async t => {
  const { payment, order, log, hooks } = fixture(t);
  const rejected: Record<string, string>[] = [
    { TradeStatus: '0' }, { TradeStatus: '10300066' }, { TradeNo: '' }, { PaymentDate: '' },
    { PaymentDate: 'invalid' }, { PaymentType: 'BNPL_URICH' }, { PaymentType: 'ATM_ESUN' },
    { PaymentType: 'Credit_FAKE' }, { SimulatePaid: '1' }, { CustomField1: 'other' },
  ];
  for (const changes of rejected) {
    hooks.response = signed({ ...query, ...changes });
    await reconcileRefillTrade(input);
    assert.equal(payment.status, 'pending', JSON.stringify(changes));
    assert.equal(order.status, 'payment_pending');
  }
  hooks.response = { ...signed(query), TradeStatus: '10200095' };
  await reconcileRefillTrade(input);
  assert.equal(payment.status, 'pending');
  assert.deepEqual(log.events, []);
  assert.deepEqual(log.jobs, []);
});

test('verified closed trade with no gateway number releases a legacy pending attempt exactly once', async t => {
  const { order, payment, log, hooks } = fixture(t);
  payment.status = 'failed';
  payment.callbackPayload = { RtnCode: '10300066' };
  hooks.response = signed({ ...fields, TradeStatus: '10200095', TradeNo: '' });
  assert.equal((await reconcileRefillTrade(input)).updated, true);
  assert.equal((await reconcileRefillTrade(input)).updated, false);
  assert.equal(payment.callbackPayload?.TradeStatus, '10200095');
  assert.equal(payment.callbackPayload?.RtnCode, undefined);
  assert.equal(order.status, 'payment_failed');
  assert.deepEqual(log.audit, ['ecpay_payment_failed']);
  assert.deepEqual(log.events, []);
});

test('a later duplicate keeps its receipt audit separate from the paid event', async t => {
  const { log } = fixture(t);
  await handleEcpayCallback(notice());
  await handleEcpayCallback(notice());
  assert.deepEqual(log.audit, ['ecpay_payment_paid', 'ecpay_callback_duplicate']);
  assert.deepEqual(log.events, [129]);
  assert.deepEqual(log.jobs, ['line:refill-paid:order-1']);
});

test('a changed order total requires review before confirming pickup', async t => {
  const { order, payment, log } = fixture(t);
  order.totalAmount = 99;
  await handleEcpayCallback(notice());
  assert.equal(order.status, 'payment_pending');
  assert.equal(payment.status, 'pending');
  assert.deepEqual(log.events, []);
  assert.deepEqual(log.jobs, []);
});

test('a completed callback wins over a stale signed query that arrived later', async t => {
  const { payment, order, log, hooks } = fixture(t);
  await handleEcpayCallback(notice());
  hooks.response = signed({ ...fields, TradeStatus: '10200095' });
  assert.equal((await reconcileRefillTrade(input)).updated, false);
  assert.equal(payment.status, 'paid');
  assert.equal(order.status, 'paid_waiting_return');
  assert.deepEqual(log.audit, ['ecpay_payment_paid']);
  assert.deepEqual(log.events, [129]);
});
