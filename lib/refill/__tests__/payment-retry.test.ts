import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { prisma } from '@/lib/prisma';
import { initiateRefillPayment } from '@/lib/refill/payment';

const ENV_KEYS = [
  'APP_ENV',
  'EXTERNAL_EFFECTS_MODE',
  'ECPAY_MERCHANT_ID',
  'ECPAY_HASH_KEY',
  'ECPAY_HASH_IV',
  'ECPAY_PAYMENT_URL',
  'ECPAY_RETURN_URL',
  'ECPAY_ORDER_RESULT_URL',
  'NEXT_PUBLIC_APP_URL',
] as const;

const oldEnv = new Map<string, string | undefined>();
const originalTransaction = prisma.$transaction;
type TransactionMock = (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;

describe('refill payment retry', () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) oldEnv.set(key, process.env[key]);
    process.env.APP_ENV = 'production';
    process.env.EXTERNAL_EFFECTS_MODE = 'enabled';
    process.env.ECPAY_MERCHANT_ID = 'synthetic-merchant';
    process.env.ECPAY_HASH_KEY = 'synthetic-hash-key';
    process.env.ECPAY_HASH_IV = 'synthetic-hash-iv';
    process.env.ECPAY_PAYMENT_URL = 'https://payment.example.test/checkout';
    process.env.ECPAY_RETURN_URL = 'https://app.example.test/return';
    process.env.ECPAY_ORDER_RESULT_URL = 'https://app.example.test/callback';
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = oldEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    (prisma as unknown as { $transaction: typeof originalTransaction }).$transaction =
      originalTransaction;
  });

  it('blocks repeat clicks until a confirmed failure, then opens a fresh attempt on the same order', async () => {
    let status = 'draft';
    let sequence = 0;
    let quantity = 1;
    let merchantStatus = 'active';
    const tradeNos: string[] = [];
    const payments: { status: string; purpose: string; amount: number }[] = [];

    (prisma as unknown as { $transaction: TransactionMock }).$transaction = async (
      fn: (tx: unknown) => Promise<unknown>,
    ) => {
      const tx = {
        $queryRaw: async () => [{ id: 'refill-1', quantity, name: '菜菜雞' }],
        merchant: { findUnique: async () => ({
          id: 'merchant-1', merchantId: 'MER-1', name: '測試店家', status: merchantStatus,
        }) },
        store: { findUnique: async () => ({ slug: 'mer_1', name: '測試店家' }) },
        merchantCommercialModule: { findMany: async () => [] },
        paymentOrder: {
          create: async ({ data }: { data: { merchantTradeNo: string; status: string; purpose: string; amount: number } }) => {
            payments.push({ ...data });
            tradeNos.push(data.merchantTradeNo);
            sequence += 1;
            return {
              id: `payment-${sequence}`,
              ...data,
              amount: 129,
            };
          },
        },
        refillOrder: {
          findMany: async () => [],
          findUnique: async () => ({
            requestedFlavourId: 'chicken',
            id: 'refill-1',
            customerId: 'customer-1',
            merchantId: 'merchant-1',
            orderType: 'first',
            deliveryMode: 'first',
            baseAmount: 129,
            extraAmount: 0,
            totalAmount: 129,
            status,
            oldContainerSerial: null,
            merchant: { name: '測試店家' },
            payments: [...payments],
          }),
          update: async ({ data }: { data: { status: string } }) => {
            status = data.status;
            return {};
          },
        },
        jarCode: { findFirst: async () => null },
        refillAuditLog: { create: async () => ({}) },
      };
      return fn(tx);
    };

    const first = await initiateRefillPayment({
      orderId: 'refill-1',
      customerId: 'customer-1',
    });
    await assert.rejects(
      initiateRefillPayment({ orderId: 'refill-1', customerId: 'customer-1' }),
      { code: 'PAYMENT_PENDING', status: 409 },
    );
    assert.equal(tradeNos.length, 1);
    status = 'payment_failed';
    payments[0].status = 'failed';
    const attempt = () => initiateRefillPayment({ orderId: 'refill-1', customerId: 'customer-1' });
    merchantStatus = 'inactive';
    await assert.rejects(attempt, { code: 'STORE_NOT_READY', status: 409 });
    merchantStatus = 'active';
    quantity = 0;
    await assert.rejects(attempt, { code: 'FLAVOUR_OUT_OF_STOCK', status: 409 });
    assert.equal(tradeNos.length, 1, 'a stale draft must not reach checkout');
    assert.equal(status, 'payment_failed');
    quantity = 1;
    const retry = await initiateRefillPayment({
      orderId: 'refill-1',
      customerId: 'customer-1',
    });

    assert.equal(status, 'payment_pending');
    assert.equal(tradeNos.length, 2);
    assert.notEqual(first.paymentOrderId, retry.paymentOrderId);
    assert.notEqual(first.merchantTradeNo, retry.merchantTradeNo);
    assert.equal(first.amount, 129);
    assert.equal(retry.amount, 129);
    assert.equal(first.checkout.fields.TotalAmount, '129');
    assert.equal(first.checkout.fields.ClientBackURL, 'https://app.example.test/return?orderId=refill-1');
    assert.equal(first.checkout.fields.OrderResultURL, 'https://app.example.test/return');
  });

  it('protects unresolved legacy payments, paid orders and pending top-ups under the order lock', async () => {
    const customer = { orderId: 'refill-1', customerId: 'customer-1' };
    let locks = 0;
    const base = { purpose: 'refill', amount: 99, status: 'paid' };
    const order = {
      id: 'refill-1', customerId: 'customer-1', merchantId: 'merchant-1',
      status: 'payment_failed', orderType: 'first', deliveryMode: 'first',
      baseAmount: 129, extraAmount: 0, totalAmount: 129,
      payments: [{ purpose: 'refill', amount: 129, status: 'failed',
        callbackPayload: { RtnCode: '10300066' } }] as unknown[],
    };
    (prisma as unknown as { $transaction: TransactionMock }).$transaction = async fn =>
      fn({
        $queryRaw: async () => { locks++; return [{ id: order.id }]; },
        refillOrder: { findUnique: async () => order },
        paymentOrder: { create: async ({ data }: { data: object }) => ({ ...data, id: 'payment-2' }) },
        refillAuditLog: { create: async () => ({}) },
      });
    await assert.rejects(initiateRefillPayment(customer), { code: 'PAYMENT_PENDING' });
    order.payments = [{ ...base, amount: 129 }];
    await assert.rejects(initiateRefillPayment(customer), { code: 'ALREADY_PAID' });
    await assert.rejects(initiateRefillPayment({ ...customer, customerId: 'other' }), { code: 'ORDER_NOT_FOUND' });
    Object.assign(order, {
      status: 'awaiting_extra_payment', orderType: 'exchange', deliveryMode: 'exchange',
      baseAmount: 99, totalAmount: 99, paidAt: new Date(),
    });
    const extra = { ...customer, purpose: 'extra_topup' as const };
    order.payments = [base, { purpose: 'extra_topup', amount: 30, status: 'pending' }];
    await assert.rejects(initiateRefillPayment(extra), { code: 'PAYMENT_PENDING' });
    order.payments = [];
    await assert.rejects(initiateRefillPayment(extra), { code: 'INVALID_TOPUP' });
    order.payments = [base];
    const topup = await initiateRefillPayment(extra);
    assert.equal(topup.checkout.fields.TotalAmount, '30');
    assert.equal(topup.amount, 30);
    assert.equal(locks, 6);
  });
});
