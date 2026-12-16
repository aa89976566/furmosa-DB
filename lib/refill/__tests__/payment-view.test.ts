import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cancelUnpaidRefillOrder, serializeOrder } from '@/lib/refill/service';
import { prisma as refillDb } from '@/lib/prisma';

const order = {
  id: 'one', status: 'payment_failed', orderType: 'first', deliveryMode: 'first',
  baseAmount: 129, extraAmount: 0, totalAmount: 129, petName: null,
  oldContainerSerial: null, newContainerSerial: null, missingContainerNote: null,
  paidAt: null, completedAt: null, appointment: null,
  merchant: { id: 'store', name: '測試店', merchantId: 'test' },
};
const payment = {
  id: 'p', merchantTradeNo: 'internal', purpose: 'refill', amount: 129,
  status: 'failed', callbackPayload: { RtnCode: '0', cardField: 'private' },
  providerTradeNo: 'private',
};

test('customer view excludes gateway details, and only allows retry after a terminal failure', () => {
  const view = serializeOrder({ ...order, payments: [payment] });
  assert.deepEqual(view.payments, [{ purpose: 'refill', amount: 129, status: 'failed' }]);
  assert.equal(view.canCancel, true);
  assert.equal(view.canPay, true);
  assert.equal(view.paymentPending, false);
  assert.equal(view.extraDueAmount, 0);
});

test('older unresolved attempts outside the visible history still block retry and cancellation', () => {
  for (const old of [
    { ...payment, status: 'pending' },
    { ...payment, callbackPayload: { RtnCode: '10300066' } },
    { ...payment, callbackPayload: { RtnCode: '99999999' } },
  ]) {
    const view = serializeOrder({ ...order, payments: [...Array(5).fill(payment), old] });
    assert.equal(view.canPay, false);
    assert.equal(view.canCancel, false);
    assert.equal(view.paymentPending, true);
    assert.equal(view.status, 'payment_pending');
  }
});

test('a stale failed order with payment evidence permits neither checkout nor cancellation', async t => {
  for (const evidence of [
    { paidAt: new Date(), payments: [payment] },
    { paidAt: null, payments: [{ ...payment, status: 'paid' }] },
    { paidAt: null, payments: [{ ...payment, status: 'duplicate_paid' }] },
  ]) {
    const record = { ...order, customerId: 'owner', ...evidence };
    const view = serializeOrder(record);
    assert.equal(view.canCancel, false);
    assert.equal(view.canPay, false);
    assert.equal(view.status, 'payment_pending');
    const transaction = t.mock.method(refillDb, '$transaction', async (work: (tx: object) => Promise<unknown>) =>
      work({
        $queryRaw: async () => [{ id: record.id }],
        refillOrder: { findUnique: async () => record, update: async () => assert.fail('must not cancel') },
      }));
    await assert.rejects(cancelUnpaidRefillOrder({ orderId: record.id, customerId: 'owner' }),
      { code: 'ORDER_CANNOT_BE_CANCELLED' });
    transaction.mock.restore();
  }
});

test('only an already paid exchange can open a single NT$30 top-up', () => {
  const exchange = { ...order, orderType: 'exchange', deliveryMode: 'exchange',
    baseAmount: 99, totalAmount: 99, paidAt: new Date(), status: 'awaiting_extra_payment' };
  const base = { ...payment, amount: 99, status: 'paid' };
  const due = serializeOrder({ ...exchange, payments: [base] });
  assert.equal(serializeOrder({ ...exchange, paidAt: null, payments: [base] }).canPay, false);
  assert.equal(due.extraDueAmount, 30);
  assert.equal(due.canPay, true);
  assert.equal(due.canCancel, false);
  const processing = serializeOrder({ ...exchange, payments: [base,
    { ...payment, purpose: 'extra_topup', amount: 30, status: 'pending' }] });
  assert.equal(processing.canPay, false);
  assert.equal(processing.paymentPending, true);
  assert.equal(serializeOrder({ ...exchange, payments: [] }).canPay, false);
  for (const status of ['completed', 'cancelled', 'expired', 'paid_waiting_return', 'old_container_verified']) {
    const done = serializeOrder({ ...exchange, status, payments: [base] });
    assert.equal(done.canPay, false);
    assert.equal(done.canCancel, false);
    assert.equal(done.extraDueAmount, 0);
  }
});

test('only the owner can reconcile a pending payment, once per interval, without opening a new trade', async t => {
  const { getRefillOrderForCustomer } = await import('@/lib/refill/service');
  const { prisma } = await import('@/lib/prisma');
  const { generateCheckMacValue } = await import('@/lib/payments/ecpay/check-mac');
  const env = {
    APP_ENV: 'production', EXTERNAL_EFFECTS_MODE: 'enabled', VERCEL_ENV: '',
    ECPAY_MERCHANT_ID: 'test-merchant', ECPAY_HASH_KEY: 'test-key', ECPAY_HASH_IV: 'test-iv',
    NEXT_PUBLIC_APP_URL: 'https://app.example.test',
    ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
  };
  const old = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (old[key] == null) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  const attempt = { ...payment, merchantTradeNo: 'RF123', provider: 'ecpay', status: 'pending',
    createdAt: new Date(), updatedAt: new Date(), callbackPayload: null };
  const memberOrder = { ...order, customerId: 'owner', status: 'payment_pending' };
  const reads: string[] = [];
  let claims = 0;
  let queries = 0;
  const gateway = {
    MerchantID: 'test-merchant', MerchantTradeNo: 'RF123', TradeAmt: '129',
    TradeStatus: '0', CustomField1: 'one', TradeNo: 'test-trade', PaymentType: 'Credit_CreditCard',
  };
  t.mock.method(globalThis, 'fetch', async () => {
    queries++;
    return new Response(new URLSearchParams({ ...gateway,
      CheckMacValue: generateCheckMacValue(gateway, 'test-key', 'test-iv') }));
  });
  const orders = prisma.refillOrder as unknown as Record<string, unknown>;
  const payments = prisma.paymentOrder as unknown as Record<string, unknown>;
  const originalRead = orders.findUnique;
  const originalUpdate = payments.updateMany;
  const originalCreate = payments.create;
  t.after(() => {
    orders.findUnique = originalRead;
    payments.updateMany = originalUpdate;
    payments.create = originalCreate;
  });
  orders.findUnique = async ({ where }: { where: { id: string } }) => {
    reads.push(where.id);
    return { ...memberOrder, payments: [{ ...attempt }] };
  };
  payments.create = async () => { throw new Error('Viewing status must never create a payment'); };
  payments.updateMany = async ({ where, data }: { where: typeof attempt; data: { updatedAt: Date } }) => {
    assert.equal(where.id, attempt.id);
    assert.equal(where.status, attempt.status);
    if (+where.updatedAt !== +attempt.updatedAt) return { count: 0 };
    claims++;
    attempt.updatedAt = data.updatedAt;
    return { count: 1 };
  };
  const read = () => getRefillOrderForCustomer('one', 'owner');
  assert.equal((await read()).paymentPending, true);
  assert.equal(queries, 0);
  attempt.createdAt = attempt.updatedAt = new Date(Date.now() - 11 * 60_000);
  await assert.rejects(getRefillOrderForCustomer('one', 'other'), { code: 'ORDER_NOT_FOUND' });
  assert.equal(claims, 0);
  const responses = await Promise.all([read(), read(), read()]);
  assert.equal(queries, 1);
  assert.equal(claims, 1);
  assert.equal(responses.every(v => v.paymentPending && !v.canPay && !v.canCancel), true);
  assert.equal((await read()).paymentPending, true);
  assert.equal(queries, 1);
  assert.ok(reads.every(id => id === 'one'));
});
