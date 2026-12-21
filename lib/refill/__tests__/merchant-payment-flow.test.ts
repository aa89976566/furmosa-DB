import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { classifyPaymentOrder, groupRefillReconciliations, type PaidPaymentSource } from '@/lib/pos/store-ledger';

// Only synthetic orders, signatures and in-memory delegates. No real connection or LINE delivery.
const load = createRequire(import.meta.url);
const db = {};
const path = load.resolve('@/lib/prisma');
const fake = new Module(path);
fake.exports = { prisma: db };
fake.loaded = true;
load.cache[path] = fake;
const pushes: string[] = [];
const pushPath = load.resolve('@/lib/line/push');
const fakeLine = new Module(pushPath);
fakeLine.exports = {
  pushLineMessages: async (uid: string, messages: Array<{ text: string }>) => {
    assert.equal(uid, 'local-ci-member');
    pushes.push(...messages.map(m => m.text));
    return { ok: true };
  },
};
fakeLine.loaded = true;
load.cache[pushPath] = fakeLine;
const { notifyRefillCompleted } = load('@/lib/refill/notify') as typeof import('@/lib/refill/notify');
const { markMissingContainer, completeRefillDelivery, listMerchantRefillOrders } =
  load('@/lib/refill/merchant') as typeof import('@/lib/refill/merchant');
const { initiateRefillPayment } = load('@/lib/refill/payment') as typeof import('@/lib/refill/payment');
const { handleEcpayCallback } = load('@/lib/refill/callback') as typeof import('@/lib/refill/callback');
const { getRefillOrderForCustomer } = load('@/lib/refill/service') as typeof import('@/lib/refill/service');
const { loadCustomerDetail } = load('@/lib/customers/load-customer-detail') as typeof import('@/lib/customers/load-customer-detail');
const { redeemJarCode } = load('@/lib/jar-exchange/redeem-code') as typeof import('@/lib/jar-exchange/redeem-code');
const { pickupEntryEnabled, pickupPointStatus } = load('@/lib/refill/pickup-points') as typeof import('@/lib/refill/pickup-points');
const { recordJarExchangeSaleOnRedeem } = load('@/lib/jar-exchange/revenue') as typeof import('@/lib/jar-exchange/revenue');

const env = process.env;
const synthetic = {
  NODE_ENV: 'test' as const, APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', FINANCIAL_LEDGER_DUAL_WRITE: '1',
  ECPAY_MERCHANT_ID: 'offline-store', ECPAY_HASH_KEY: 'offline-key', ECPAY_HASH_IV: 'offline-iv',
  ECPAY_PAYMENT_URL: 'https://checkout.example.test/', NEXT_PUBLIC_APP_URL: 'https://app.example.test',
};
beforeEach((t) => {
  const context = t as TestContext;
  process.env = { ...synthetic };
  const fetch = context.mock.method(globalThis, 'fetch', async () => { throw new Error('No external requests'); });
  context.after(() => assert.equal(fetch.mock.callCount(), 0));
});
after(() => { process.env = env; });

type Row = Record<string, unknown>;
type Query = { where: Row };
type Write = Query & { data: Row };
type Payment = Pick<PaidPaymentSource, 'id' | 'provider' | 'purpose' | 'status' | 'amount' | 'createdAt' | 'paidAt' | 'refillOrderId'>
  & { merchantTradeNo: string };

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR' && Array.isArray(value)) return value.some((sub) => matches(row, sub));
    if (key === 'AND' && value && typeof value === 'object' && !Array.isArray(value)) return matches(row, value as Row);
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if (Array.isArray(row[key])) {
        if ('some' in value && !row[key].some((item) => matches(item, value.some as Row))) return false;
        if ('none' in value && row[key].some((item) => matches(item, value.none as Row))) return false;
        return 'some' in value || 'none' in value;
      }
      if ('in' in value && Array.isArray(value.in)) return value.in.includes(row[key]);
      if ('not' in value) return row[key] !== value.not;
      if ('gte' in value) return Number(row[key]) >= Number(value.gte);
      throw new Error('Unsupported predicate: ' + key);
    }
    return row[key] === value;
  });
}

function updateMany(rows: Row[], { where, data }: Write) {
  const found = rows.filter((row) => matches(row, where));
  for (const row of found) {
    for (const [key, value] of Object.entries(data)) {
      row[key] = value && typeof value === 'object' && 'decrement' in value
        ? Number(row[key]) - Number(value.decrement) : value;
    }
  }
  return { count: found.length };
}

const input = { orderId: 'refill-1', merchantId: 'store-1', actorId: 'staff-1', choice: 'topup' } as const;

function fixture(type: 'first' | 'exchange' = 'exchange') {
  const customer = { id: 'member-1', name: '測試會員', services: [], storeId: 'store-1', orders: [], subscriptions: [] };
  const merchant = { id: input.merchantId, merchantId: 'MER-1', name: '測試門市', status: 'active' };
  const amount = type === 'first' ? 129 : 99;
  const payments: Payment[] = [{
    id: 'base', provider: 'ecpay', purpose: 'refill', status: 'paid', amount,
    createdAt: new Date(), paidAt: new Date(), refillOrderId: input.orderId, merchantTradeNo: 'RFBASE',
  }];
  const order = {
    id: input.orderId, merchantId: merchant.id, customerId: customer.id, merchant, customer,
    orderType: type, deliveryMode: type, baseAmount: amount, totalAmount: amount, extraAmount: 0,
    status: 'paid_waiting_return', createdAt: new Date(), paidAt: new Date() as Date | null,
    oldContainerSerial: type === 'first' ? null : '11111111', newContainerSerial: null,
    appointment: null, requestedFlavourId: 'flavour-1', deliveredFlavourId: null as string | null,
    requestedFlavour: { id: 'flavour-1', name: '菜菜雞', weightGrams: 25 }, payments,
  };
  const audit: string[] = [];
  const auditLogs: Row[] = [];
  const events: Row[] = [];
  const points: Row[] = [];
  const stockTxns: Row[] = [];
  const productTxns: Row[] = [];
  const jobs = new Set<string>();
  const sales: Row[] = [];
  const jar = { id: 'jar-1', code: '22222222', status: 'unused', redeemedByCustomerId: null, pointValue: 1 };
  const oldJar = { id: 'old', code: '11111111', status: 'used', returnedAt: null, redeemedByCustomerId: customer.id, lockedByRefillOrderId: order.id };
  const stock = { id: 'stock-1', flavourId: 'flavour-1', isAvailable: true, quantity: 3,
    flavour: { ...order.requestedFlavour, isActive: true } };
  const readOrder = ({ include, select }: Query & { include?: Row; select?: Row }) => ({
    ...order,
    deliveredFlavour: (include ?? select)?.deliveredFlavour && order.deliveredFlavourId === stock.flavourId ? stock.flavour : null,
  });
  const product = { id: 'stock-2', merchantId: merchant.id, productId: 'product-1', quantity: 3 };
  const record = (rows: Row[]) => async ({ data }: Write) => {
    const row = { ...data, id: String(rows.length + 1) };
    rows.push(row);
    return row;
  };
  const beforeWrite = { run: () => {} };
  const updateOrder = (args: Write) => {
    beforeWrite.run();
    return updateMany([order], args);
  };

  Object.assign(db, {
    $transaction: async (run: (tx: typeof db) => unknown) => run(db),
    $queryRaw: async (query: { strings?: readonly string[] } | TemplateStringsArray, ...values: unknown[]) => {
      const sql = ('strings' in query ? query.strings : query as TemplateStringsArray)?.join('?') ?? '';
      if (sql.includes('AS "jarPointsMerchantId"')) {
        return values.at(-1) === customer.id ? [{ jarPointsMerchantId: customer.storeId, hasBinding: true }] : [];
      }
      if (sql.includes('AS "pointsBalance"')) {
        const keys = (values[0] as { values: unknown[] }).values;
        assert.ok(keys.includes(customer.id) && keys.includes(merchant.id));
        const local = points.filter(p => p.sourceType === 'jar_code_redeem' && p.sourceRefId === jar.id);
        return [{ pointsBalance: local.reduce((sum, p) => sum + Number(p.pointsChange), 0) }];
      }
      if (sql.includes('merchant_refill_stocks') && sql.includes('refill_flavours')) {
        assert.deepEqual(values, ['mer_1', stock.flavourId]);
        return [{ quantity: stock.quantity, name: stock.flavour.name }];
      }
      if (sql.includes('refill_flavours')) return [{ product_id: product.productId }];
      if (sql.includes('merchant_refill_stocks')) return [{ id: stock.id }];
      if (sql.includes('jar_codes')) return [{ id: jar.id }];
      if (sql.includes('FOR NO KEY UPDATE') && sql.includes('"Customer"')) return [{ id: customer.id }];
      if (sql.includes('pg_advisory_xact_lock')) return [{ ok: 1 }];
      if (sql.includes('refill_orders')) return sql.includes('"merchant_id"') && values[1] !== merchant.id ? [] : [{ id: order.id }];
      throw new Error('Unsupported transaction query');
    },
    customer: { findUnique: async ({ where }: Query) => matches(customer, where) ? customer : null },
    customerService: {
      findUnique: async ({ where }: { where: { customerId_serviceType: { serviceType: string } } }) =>
        where.customerId_serviceType.serviceType === 'jar_exchange' ? { serviceStatus: 'active' } : null,
    },
    merchant: { findUnique: async ({ where }: Query) => matches(merchant, where) ? merchant : null, findMany: async () => [merchant] },
    merchantCommercialModule: { findMany: async () => [] },
    store: { findUnique: async () => ({ id: 's1', slug: 'mer_1', name: merchant.name }) },
    appointment: { findMany: async () => [] },
    groomingCoupon: { findMany: async () => [], count: async () => 0 },
    order: { count: async () => sales.length, findFirst: async () => null, create: record(sales) },
    product: { findFirst: async () => ({ id: product.productId, price: 129, name: '菜菜雞', sku: 'TEST' }) },
    memberPointsLedger: {
      findMany: async ({ where }: Query) => points.filter(p => matches(p, where)),
      findFirst: async ({ where }: Query) => points.filter(p => matches(p, where)).at(-1) ?? null,
      aggregate: async () => ({ _sum: { pointsChange: null } }), create: record(points),
    },
    jarCode: {
      findFirst: async ({ where }: Query) => matches(oldJar, where) ? oldJar : null,
      findUnique: async ({ where }: Query) => matches(jar, where) ? { ...jar } : null,
      updateMany: async (args: Write) => updateMany([jar, oldJar], args),
      findMany: async ({ where }: Query) => [jar].filter(row => matches(row, where)), count: async () => 0,
    },
    merchantRefillStock: { findUnique: async () => ({ ...stock }), updateMany: async (args: Write) => updateMany([stock], args) },
    merchantStock: {
      findMany: async ({ where }: Query) => matches(product, where) ? [{ ...product }] : [],
      updateMany: async (args: Write) => updateMany([product], args),
    },
    refillStockTxn: { create: record(stockTxns) },
    merchantStockTxn: { create: record(productTxns) },
    automationJob: {
      upsert: async ({ create }: { create: { jobKey: string } }) => {
        jobs.add(create.jobKey);
        return { id: create.jobKey };
      },
      updateMany: async () => ({ count: 0 }), // Keep jobs queued, never call LINE.
    },
    financialEvent: { findUnique: async ({ where }: Query) => events.find(row => matches(row, where)), create: record(events) },
    refillOrder: {
      findUnique: async (args: Query) => matches(order, args.where) ? readOrder(args) : null,
      findFirst: async ({ where }: Query) => matches(order, where) ? { id: order.id } : null,
      findMany: async (args: Query & { select?: Row; take?: number }) => {
        if (args.where.status === 'completed') {
          assert.equal(args.where.customerId, customer.id);
          assert.equal(args.take, 3);
          assert.equal(args.select?.deliveredQuantity, true);
          assert.equal(args.select?.newContainerSerial, undefined);
        }
        return matches({ ...order, auditLogs }, args.where) ? [readOrder(args)] : [];
      },
      updateMany: async (args: Write) => updateOrder(args),
      update: async (args: Write) => {
        assert.equal(updateOrder(args).count, 1);
        return { ...order };
      },
    },
    paymentOrder: {
      create: async ({ data }: { data: Payment }) => {
        const payment = { ...data, id: 'p' + payments.length, createdAt: new Date(), paidAt: null };
        payments.push(payment);
        return { ...payment };
      },
      findFirst: async ({ where }: Query) => payments.find((p) => matches(p, where)) ?? null,
      findMany: async ({ where }: Query) => payments.filter((p) => matches(p, where)),
      findUnique: async ({ where }: Query) => {
        const payment = payments.find((p) => matches(p, where));
        return payment ? { ...payment, refillOrder: { ...order } } : null;
      },
      updateMany: async (args: Write) => updateMany(payments, args),
    },
    statusAuditLog: { findFirst: async () => null },
    refillAuditLog: { findFirst: async () => null, create: async ({ data }: Write) => {
      auditLogs.push(data);
      return audit.push(String(data.action));
    } },
  });
  return { order, payments, audit, beforeWrite, events, jobs, points, stock, product, stockTxns, productTxns, jar, oldJar, sales };
}

test('領取頁只在指定的測試 LINE 開放，僅顯示本人、同店、已付款交付罐的帳本紀錄', async () => {
  const { order, jar, points } = fixture('first');
  const detail = { id: order.id, merchantId: order.merchantId, status: 'completed', newContainerSerial: jar.code, paidAt: new Date().toISOString() };
  Object.assign(order, { status: 'completed', completedAt: new Date(), newContainerSerial: jar.code });
  const read = () => pickupPointStatus(detail, order.customerId);
  assert.equal(pickupEntryEnabled(), false);
  Object.assign(process.env, { VERCEL_ENV:'preview', VERCEL_GIT_COMMIT_REF:'codex/rf1216', LINE_LIFF_ID_REFILL:'2011004252-lFGArUGj' });
  assert.equal(await read(), undefined);
  process.env.APP_ENV = 'preview';
  assert.equal(await read(), 'review');
  Object.assign(jar, { status: 'issued', issuedAt: new Date(), issuedMerchantId: order.merchantId, redeemedByCustomerId: order.customerId });
  assert.equal(await read(), 'available');
  assert.equal(await pickupPointStatus(detail, 'other'), 'review');
  assert.equal(await pickupPointStatus({ ...detail, merchantId: 'other' }, order.customerId), 'review');
  assert.equal(await pickupPointStatus({ ...detail, paidAt: null }, order.customerId), 'review');
  assert.equal(await pickupPointStatus({ ...detail, status: 'paid_waiting_return' }, order.customerId), undefined);
  jar.status = 'used';
  assert.equal(await read(), 'review');
  points.push({id:'p', customerId:order.customerId, sourceType:'jar_code_redeem', sourceRefId:jar.id, pointsChange:1});
  assert.equal(await read(), 'review', '需核對實際入點店家');
  Object.assign(jar, { returnedMerchantId: order.merchantId });
  assert.equal(await read(), 'credited');
  process.env.VERCEL_GIT_COMMIT_REF = 'other';
  assert.equal(await read(), undefined);
});

test('已領取預購並行核對原罐、店家和同碼訂單，驗證後才讀當下帳本', async t => {
  const { order, jar, points } = fixture('first');
  Object.assign(process.env, { APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    LINE_LIFF_ID_REFILL: '2011004252-lFGArUGj' });
  const detail = { ...order, status: 'completed', completedAt: new Date(), newContainerSerial: jar.code };
  Object.assign(order, detail);
  Object.assign(jar, { status: 'issued', issuedAt: new Date(), issuedMerchantId: order.merchantId, redeemedByCustomerId: order.customerId });
  const source = db as {
    $queryRaw: (...args: unknown[]) => Promise<unknown>;
    jarCode: { findUnique: (args: Query) => Promise<Row | null> };
    refillOrder: { findMany: (args: Query) => Promise<Row[]> };
    memberPointsLedger: { findMany: (args: Query) => Promise<Row[]> };
  };
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const readJar = source.jarCode.findUnique;
  const jars = t.mock.method(source.jarCode, 'findUnique', async (args: Query) => { await wait; return readJar(args); });
  const members = t.mock.method(source, '$queryRaw');
  const orders = t.mock.method(source.refillOrder, 'findMany');
  const ledger = t.mock.method(source.memberPointsLedger, 'findMany');
  const read = () => pickupPointStatus(detail, order.customerId);
  const first = read();
  await Promise.resolve();
  const started = [jars, members, orders, ledger].map(fn => fn.mock.callCount());
  release();
  assert.equal(await first, 'available');
  assert.deepEqual(started, [1, 1, 1, 0]);
  assert.deepEqual([jars, members, orders, ledger].map(fn => fn.mock.callCount()), [1, 1, 1, 1]);
  points.push({ customerId: order.customerId, sourceType: 'refill_completed', sourceRefId: order.id, pointsChange: 1 });
  assert.equal(await read(), 'credited');
  orders.mock.mockImplementation(async () => [detail, { ...detail, id: 'another-order', merchantId: 'other-store' }]);
  assert.equal(await read(), 'review');
  assert.equal(ledger.mock.callCount(), 2);
});

test('領取通知延遲時只依原單和入點帳本顯示，已輸碼不要求再輸一次', async () => {
  const { order, jar, points } = fixture('first');
  pushes.length = 0;
  Object.assign(order.customer, { lineUserId: 'local-ci-member' });
  const delayed = () => notifyRefillCompleted(order.id, false);
  await delayed();
  assert.deepEqual(pushes, [], '尚未交付不通知完成');
  await completeRefillDelivery({ ...input, quantity: 1, flavourId: 'flavour-1', newSerialRaw: jar.code, emptyJarConfirmed: false });
  await delayed();
  assert.match(pushes[0], /8 位/);
  assert.doesNotMatch(pushes[0], /已入點|已集點|\+1/);
  const credit = await redeemJarCode(order.customerId, jar.code, { refillOrderId: order.id });
  assert.ok(credit.ok);
  points.push({ customerId: order.customerId, sourceType: 'adjustment', pointsChange: 3, balanceAfter: 4 });
  const before = structuredClone(points);
  await delayed();
  assert.equal(pushes.length, 2);
  assert.match(pushes[1], /已集點.*本店目前有 1 點/);
  assert.doesNotMatch(pushes[1], /4 點/);
  assert.doesNotMatch(pushes[1], /8 位|再輸入|22222222/);
  Object.assign(jar, { returnedMerchantId: 'other' });
  await notifyRefillCompleted(order.id, true);
  assert.equal(pushes.length, 3);
  assert.doesNotMatch(pushes[2], /已集點|8 位|再輸入|4 點|\+1/);
  assert.deepEqual(points, before);
});

test('POS 只標記原續罐單待補款，不代替會員建立交易，重送也不會重複稽核', async () => {
  const { order, payments, audit } = fixture();
  const result = await markMissingContainer(input);
  assert.deepEqual(result, { ok: true, choice: 'topup', status: 'awaiting_extra_payment' });
  assert.equal(order.status, 'awaiting_extra_payment');
  assert.equal(order.totalAmount, 99);
  assert.equal(order.extraAmount, 0);
  await assert.rejects(markMissingContainer(input), { code: 'INVALID_STATUS' });
  assert.deepEqual(payments.map(p => p.purpose), ['refill']);
  assert.deepEqual(audit, ['missing_container_topup']);
});

test('已完成、他店、首罐、已補款、金額不符及未付款的訂單均不可標記待補款', async () => {
  for (const change of [
    { status: 'completed' }, { merchantId: 'elsewhere' }, { orderType: 'first' },
    { deliveryMode: 'first' }, { totalAmount: 129 }, { baseAmount: 129 }, { extraAmount: 30 }, { paidAt: null },
  ]) {
    const { order, audit, payments } = fixture();
    Object.assign(order, change);
    const previous = { ...order };
    await assert.rejects(markMissingContainer(input), { name: 'RefillError' });
    assert.deepEqual(order, previous);
    assert.deepEqual(audit, []);
    assert.deepEqual(payments.map(p => p.purpose), ['refill']);
  }
});

test('店員送出前另一台裝置已交付，原訂單維持完成且不留錯誤的補款紀錄', async () => {
  const { order, beforeWrite, audit } = fixture();
  beforeWrite.run = () => { order.status = 'completed'; };
  await assert.rejects(markMissingContainer(input), { code: 'INVALID_STATUS' });
  assert.equal(order.status, 'completed');
  assert.deepEqual(audit, []);
});

test('保留下次領取維持付款狀態與原金額', async () => {
  const { order, payments, audit } = fixture();
  await markMissingContainer({ ...input, choice: 'keep' });
  assert.equal(order.status, 'paid_waiting_return');
  assert.equal(order.totalAmount, 99);
  assert.deepEqual(audit, ['missing_container_keep']);
  assert.deepEqual(payments.map(p => p.purpose), ['refill']);
});

test('只有時間戳記而缺少已付 99 元的原付款紀錄時不開放補款', async () => {
  for (const change of [{ status: 'failed' }, { amount: 129 }, { purpose: 'extra_topup' }]) {
    const { order, payments, audit } = fixture();
    Object.assign(payments[0], change);
    await assert.rejects(markMissingContainer(input), { name: 'RefillError' });
    assert.equal(order.status, 'paid_waiting_return');
    assert.deepEqual(audit, []);
  }
});

test('已有處理中或已付的補款，不得再次標記待補款', async () => {
  for (const status of ['paid', 'pending']) {
    const { order, payments, audit } = fixture();
    payments.push({ ...payments[0], id: 'existing', merchantTradeNo: 'XTEXISTING', purpose: 'extra_topup', amount: 30, status });
    await assert.rejects(markMissingContainer(input), { code: 'INVALID_STATUS' });
    assert.equal(order.status, 'paid_waiting_return');
    assert.deepEqual(audit, []);
  }
});

async function payAndReplay(customerId: string, purpose: Payment['purpose'], amount: number) {
  const checkout = await initiateRefillPayment({ orderId: input.orderId, customerId, purpose });
  assert.equal(checkout.amount, amount);
  assert.equal(checkout.checkout.fields.TotalAmount, String(amount));
  const fields = {
    MerchantID: synthetic.ECPAY_MERCHANT_ID, MerchantTradeNo: checkout.merchantTradeNo,
    TradeNo: 'gateway-' + checkout.paymentOrderId, CustomField1: input.orderId, TradeAmt: String(amount),
    RtnCode: '1', SimulatePaid: '0', PaymentType: 'Credit_CreditCard',
  };
  const signed = { ...fields, CheckMacValue: generateCheckMacValue(fields, synthetic.ECPAY_HASH_KEY, synthetic.ECPAY_HASH_IV) };
  assert.equal((await handleEcpayCallback(signed)).updated, true);
  assert.equal((await handleEcpayCallback(signed)).updated, false);
}

for (const [type, topup, amount] of [['first', false, 129], ['exchange', false, 99], ['exchange', true, 99]] as const) {
  test(`離線重送：${type} ${amount}${topup ? ' + 30' : ''}，會員、HQ、POS 同單，交付與序號登錄只生效一次`, async () => {
    const { order, payments, audit, events, jobs, stock, product, stockTxns, productTxns, jar, oldJar, points, sales } = fixture(type);
    order.status = 'draft';
    order.paidAt = null;
    payments.length = 0;
    const delivery = {
      ...input, quantity: 1, flavourId: 'flavour-1', newSerialRaw: jar.code,
      emptyJarConfirmed: type === 'exchange' && !topup,
    };
    await payAndReplay(order.customerId, 'refill', amount);
    if (topup) {
      await markMissingContainer(input);
      const due = await getRefillOrderForCustomer(order.id, order.customerId);
      assert.equal(due.extraDueAmount, 30);
      assert.equal(due.canPay, true);
      assert.equal(due.totalAmount, 99);
      assert.equal(payments.length, 1);
      await assert.rejects(completeRefillDelivery(delivery), { code: 'INVALID_STATUS' });
      await assert.rejects(initiateRefillPayment({
        orderId: order.id, customerId: 'wrong-member', purpose: 'extra_topup',
      }), { code: 'ORDER_NOT_FOUND' });
      assert.equal(oldJar.lockedByRefillOrderId, order.id);
      await payAndReplay(order.customerId, 'extra_topup', 30);
      assert.equal(oldJar.lockedByRefillOrderId, null);
      assert.equal(order.oldContainerSerial, null);
      assert.equal(audit.filter(a => a === 'topup_released_old_jar').length, 1);
    }
    const member = await getRefillOrderForCustomer(order.id, order.customerId);
    const hq = (await loadCustomerDetail(order.customerId))?.openRefillOrders;
    assert.equal(hq?.[0]?.statusLabel, topup || type === 'first' ? '已付款 待領取' : '已付款 待驗舊罐');
    assert.equal('auditLogs' in hq![0], false);
    assert.equal(hq![0].payments.some(payment => 'callbackPayload' in payment), false);
    const pos = await listMerchantRefillOrders(order.merchantId, 'paid_open');
    assert.equal(hq?.length, 1);
    assert.equal(pos.length, 1);
    assert.equal(pos[0].paid, true);
    for (const row of [member, hq![0], pos[0]]) {
      assert.equal(row.id, 'refill-1');
      assert.equal(row.status, 'paid_waiting_return');
      assert.equal(row.deliveryMode, topup ? 'first' : type);
      assert.equal(row.totalAmount, topup ? 129 : amount);
      assert.equal(row.extraAmount, topup ? 30 : 0);
    }
    assert.equal(member.canPay, false);
    assert.equal(member.extraDueAmount, 0);
    assert.equal(pos[0].productLabel, '菜菜雞');
    assert.equal(hq![0].requestedFlavour?.name, member.requestedFlavour?.name);
    assert.deepEqual(await listMerchantRefillOrders('wrong-store'), []);
    assert.deepEqual([stock.quantity, product.quantity, points.length], [3, 3, 0]);
    assert.deepEqual(events.map(row => row.amountTwd), topup ? [99, 30] : [amount]);
    assert.equal(audit.filter(action => action === 'ecpay_payment_paid').length, topup ? 2 : 1);

    if (type === 'exchange' && !topup) {
      await assert.rejects(completeRefillDelivery({ ...delivery, emptyJarConfirmed: false }), { code: 'NEED_EMPTY_JAR' });
    }
    await assert.rejects(completeRefillDelivery({ ...delivery, merchantId: 'other-store' }), { code: 'STORE_NOT_READY' });
    assert.equal((await completeRefillDelivery(delivery)).repeated, false);
    assert.equal((await completeRefillDelivery(delivery)).repeated, true);
    assert.deepEqual(await listMerchantRefillOrders(order.merchantId, 'paid_open'), []);
    const receipt = await getRefillOrderForCustomer(order.id, order.customerId);
    const [delivered] = await listMerchantRefillOrders(order.merchantId);
    assert.deepEqual([receipt.deliveredFlavour?.name, receipt.deliveredQuantity, delivered.productLabel, delivered.deliveredQuantity],
      ['菜菜雞', 1, '菜菜雞', 1]);
    assert.deepEqual([stock.quantity, product.quantity, points.length], [2, 2, 0]);
    assert.deepEqual(stockTxns.map(row => row.changeQty), [-1]);
    assert.deepEqual(productTxns.map(row => [row.quantity, row.companyRevenue, row.settlementQuantity]), [[-1, 0, 0]]);
    assert.equal(audit.filter(action => action === 'refill_delivered').length, 1);
    assert.deepEqual([...jobs], [
      'line:refill-paid:refill-1', ...(topup ? ['line:refill-topup:refill-1'] : []), 'line:refill-completed:refill-1',
    ]);
    if (topup) {
      assert.deepEqual([oldJar.redeemedByCustomerId, oldJar.status, oldJar.returnedAt, oldJar.lockedByRefillOrderId],
        [order.customerId, 'used', null, null]);
    }
    assert.equal(jar.status, 'issued');
    assert.equal(jar.redeemedByCustomerId, order.customerId);
    const scope = { refillOrderId: order.id };
    const wrongOrder = await redeemJarCode(order.customerId, jar.code, { refillOrderId: 'another' });
    assert.equal(wrongOrder.ok, false);
    for (const change of [{merchantId:'other'}, {customerId:'other'}, {newContainerSerial:'33333333'},
      {status:'paid_waiting_return'}, {paidAt:null}, {completedAt:null}, {deliveredQuantity:2},
      {pointsAwardedAt:new Date()}]) {
      const saved = { ...order };
      Object.assign(order, change);
      assert.equal((await redeemJarCode(saved.customerId, jar.code, scope)).ok, false);
      assert.equal((await redeemJarCode(saved.customerId, jar.code)).ok, false);
      Object.assign(order, saved);
    }
    Object.assign(order, { pointsAwardedAt: null });
    assert.deepEqual([points.length, jar.status], [0, 'issued']);
    const viaReceipt = type === 'first';
    assert.equal((await redeemJarCode(order.customerId, jar.code, viaReceipt ? scope : undefined)).ok, true);
    const repeat = await redeemJarCode(order.customerId, jar.code, scope);
    assert.ok(!repeat.ok && repeat.status === 409 && repeat.alreadyCredited);
    assert.equal((await redeemJarCode(order.customerId, jar.code)).ok, false);
    assert.deepEqual(points.map(p => [p.sourceRefId, p.pointsChange, p.balanceAfter]), [['jar-1', 1, 1]]);
    // The deferred revenue writer may be retried independently of LINE.
    assert.equal(await recordJarExchangeSaleOnRedeem(order.customerId, jar.id, jar.code), null);
    assert.equal(sales.length, 0);

    const reconciled = groupRefillReconciliations(payments.map(payment => classifyPaymentOrder({
      ...payment, refillDisplay: order.id, refillOrderType: type, storeId: order.merchantId,
      customerId: order.customerId, customerName: order.customer.name, jarSerial: jar.code,
    })!));
    assert.deepEqual(payments.map(p => p.status), topup ? ['paid', 'paid'] : ['paid']);
    assert.deepEqual(reconciled.map(row => [row.refillOrderId, row.refillFee, row.surcharge, row.storeCollected]),
      [['refill-1', amount, topup ? 30 : null, 0]]);
  });
}

test('換款後會員、HQ、POS 的同筆交付一致，HQ 另列最近交付且不提供操作', async (t) => {
  const { order, stock, jar, points } = fixture('first');
  order.requestedFlavourId = 'original';
  order.requestedFlavour = { id: 'original', name: '棒棒牛', weightGrams: 0 };
  const before = await loadCustomerDetail(order.customerId);
  assert.deepEqual(before?.recentRefillDeliveries, []);
  assert.deepEqual(before?.openRefillOrders.map(row => row.id), [order.id]);
  await completeRefillDelivery({
    ...input, quantity: 1, flavourId: stock.flavourId, newSerialRaw: jar.code,
    emptyJarConfirmed: false, substitutionConfirmed: true,
  });
  const member = await getRefillOrderForCustomer(order.id, order.customerId);
  const hq = await loadCustomerDetail(order.customerId);
  const [pos] = await listMerchantRefillOrders(order.merchantId);
  assert.ok(hq);
  assert.deepEqual(hq.openRefillOrders, []);
  assert.equal(hq.recentRefillDeliveries.length, 1);
  const [delivery] = hq.recentRefillDeliveries;
  for (const row of [member, delivery]) {
    assert.deepEqual([row.id, row.requestedFlavour?.name, row.deliveredFlavour?.name, row.deliveredQuantity],
      [order.id, '棒棒牛', '菜菜雞', 1]);
  }
  assert.deepEqual([pos.id, pos.productLabel, pos.deliveredQuantity], [order.id, '菜菜雞', 1]);
  assert.deepEqual(points, []);

  const React = load('react');
  Object.assign(globalThis, { React });
  const { renderToStaticMarkup } = load('react-dom/server');
  const { JSDOM } = load('jsdom');
  const { CustomerMemberWorkspace } = load('@/components/customers/customer-member-workspace');
  // The POS receipt and the HQ member history must use the same local day.
  const redeemedAt = new Date('2026-12-31T16:05:00Z');
  hq.recentGroomingCoupons = [{
    id: 'coupon-hq', couponCode: 'TEST-HQ', pointsUsed: 10, discountAmount: 200, status: 'redeemed',
    createdAt: new Date('2026-12-31T15:52:00Z'), redeemedAt, redeemedStore: '測試門市',
    expiresAt: new Date('2027-01-31T15:59:00Z'),
  }];
  const dom = new JSDOM(renderToStaticMarkup(React.createElement(CustomerMemberWorkspace, { data: hq })));
  t.after(() => dom.window.close());
  const doc: Document = dom.window.document;
  const section = Array.from(doc.querySelectorAll('h3')).find(h => h.textContent === '最近換罐交付')?.closest('section');
  assert.ok(section);
  assert.match(section.textContent!, /實際交付 菜菜雞 25g × 1 罐.*原預購 棒棒牛.*預購編號 refill-1.*測試門市/);
  assert.equal(section.querySelector('button, a, input'), null);
  assert.equal(section.textContent!.includes(jar.code), false);
  assert.match(doc.body.textContent!, /測試門市核銷 2027\/01\/01 00:05/);
  assert.doesNotMatch(doc.body.textContent!, /待處理換罐/);
});

test('交付時舊單缺時間只接受相符的主付款紀錄，不能只靠補款或重複收款', async () => {
  for (const change of ['missing', 'extra', 'wrong', 'duplicate', 'valid']) {
    const { order, payments, stock, jar, points, sales } = fixture('first');
    order.paidAt = null;
    const delivery = { ...input, quantity: 1, flavourId: stock.flavourId, newSerialRaw: jar.code, emptyJarConfirmed: false };
    if (change === 'missing') payments.length = 0;
    if (change === 'extra') Object.assign(payments[0], { purpose: 'extra_topup', amount: 30 });
    if (change === 'wrong') payments[0].amount = 99;
    if (change === 'duplicate') payments.push({ ...payments[0], id: 'duplicate' });
    const before = structuredClone(payments);
    if (change === 'valid') {
      await completeRefillDelivery(delivery);
      assert.equal(order.paidAt, payments[0].paidAt);
      assert.deepEqual([order.status, stock.quantity, jar.status], ['completed', 2, 'issued']);
    } else {
      await assert.rejects(completeRefillDelivery(delivery), { code: 'UNPAID' });
      assert.deepEqual([order.status, stock.quantity, jar.status], ['paid_waiting_return', 3, 'unused']);
    }
    assert.deepEqual(payments, before);
    assert.deepEqual([points.length, sales.length], [0, 0]);
  }
});

test('未開啟財務流水時，原付款仍可對帳，不列入店家代收', async () => {
  delete process.env.FINANCIAL_LEDGER_DUAL_WRITE;
  const { order, payments, events } = fixture('first');
  order.status = 'draft';
  order.paidAt = null;
  payments.length = 0;
  await payAndReplay(order.customerId, 'refill', 129);
  assert.deepEqual(events, []);
  assert.deepEqual(payments.map(p => [p.status, p.amount]), [['paid', 129]]);
  const entry = classifyPaymentOrder({
    ...payments[0], refillDisplay: order.id, refillOrderType: 'first', storeId: order.merchantId,
    customerId: order.customerId, customerName: order.customer.name, jarSerial: null,
  });
  assert.equal(entry?.fundDirection, 'NO_SETTLEMENT');
  assert.equal(entry?.paymentCollector, 'FURMOSA');
});
