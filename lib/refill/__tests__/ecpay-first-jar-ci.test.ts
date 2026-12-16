import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';

const databaseUrl = process.env.CI === 'true' && process.env.NODE_ENV === 'test'
  ? process.env.DATABASE_URL
  : undefined;

test('菜菜雞首罐：綠界回傳、回跳、HQ／POS 同筆訂單與重送防重', {
  skip: databaseUrl ? false : 'requires the isolated CI database',
}, async (t) => {
  const database = new URL(databaseUrl!);
  assert.equal(database.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname));
  assert.equal(database.pathname, '/ci');
  assert.equal(database.username, 'ci');
  assert.equal(database.search, '');

  const origin = 'https://refill-ci.example.test';
  const merchantId = 'synthetic-refill-ci';
  const hashKey = 'synthetic-refill-key';
  const hashIV = 'synthetic-refill-iv';
  const settings = {
    NEXT_PUBLIC_APP_URL: origin,
    VERCEL_ENV: '',
    ECPAY_MERCHANT_ID: merchantId,
    ECPAY_HASH_KEY: hashKey,
    ECPAY_HASH_IV: hashIV,
    FINANCIAL_LEDGER_DUAL_WRITE: '1',
  };
  const previous = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);
  const externalFetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Checkout regression must not make external requests');
  });

  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const { POST: callback } = await import('@/app/api/payments/ecpay/callback/route');
  const { POST: browserReturn } = await import('@/app/api/payments/ecpay/return/route');
  const { loadCustomerDetail } = await import('@/lib/customers/load-customer-detail');
  const { refillOrderStatusLabel } = await import('@/lib/customers/customer-crm-labels');
  const { listMerchantRefillOrders } = await import('@/lib/refill/merchant');

  // The financial event is immutable. The disposable CI database owns fixture cleanup.
  const key = randomUUID().replaceAll('-', '');
  const customer = await prisma.customer.create({
    data: { customerId: `refill-ci-${key}`, name: 'CI 測試會員' },
  });
  const merchant = await prisma.merchant.create({
    data: { merchantId: `refill-ci-${key}`, name: 'CI 測試取貨店' },
  });
  const flavour = await prisma.refillFlavour.create({
    data: { code: `ci-${key}`, name: '菜菜雞', weightGrams: 25 },
  });
  const order = await prisma.refillOrder.create({
    data: {
      customerId: customer.id,
      merchantId: merchant.id,
      requestedFlavourId: flavour.id,
      orderType: 'first',
      deliveryMode: 'first',
      status: 'payment_pending',
      baseAmount: 129,
      totalAmount: 129,
      payments: {
        create: { purpose: 'refill', amount: 129, merchantTradeNo: `RF${key.slice(0, 18)}` },
      },
    },
    include: { payments: true },
  });

  const payload = {
    MerchantID: merchantId,
    MerchantTradeNo: order.payments[0].merchantTradeNo,
    TradeNo: `CI${key}`,
    RtnCode: '1',
    SimulatePaid: '0',
    TradeAmt: '129',
    CustomField1: order.id,
  };
  const signedBody = new URLSearchParams({
    ...payload,
    CheckMacValue: generateCheckMacValue(payload, hashKey, hashIV),
  });
  const request = (path: string) => new Request(origin + path, { method: 'POST', body: signedBody });

  const first = await callback(request('/api/payments/ecpay/callback'));
  assert.equal(first.status, 200);
  assert.equal(await first.text(), '1|OK');
  const paid = await prisma.refillOrder.findUniqueOrThrow({ where: { id: order.id } });
  assert.equal(paid.status, 'paid_waiting_return');
  assert.ok(paid.paidAt);

  const returned = await browserReturn(request('/api/payments/ecpay/return'));
  assert.equal(returned.status, 303);
  assert.equal(returned.headers.get('location'), `${origin}/liff/refill?orderId=${order.id}&returnType=result`);
  const retry = await callback(request('/api/payments/ecpay/callback'));
  assert.equal(await retry.text(), '1|OK');

  const hqOrder = (await loadCustomerDetail(customer.id))?.openRefillOrders.find(({ id }) => id === order.id);
  assert.ok(hqOrder);
  assert.equal(hqOrder.requestedFlavour?.name, '菜菜雞');
  assert.equal(refillOrderStatusLabel(hqOrder.status, hqOrder.orderType === 'first'), '已付款 待領取');
  assert.deepEqual(hqOrder.payments.map(({ amount, status }) => ({ amount, status })), [
    { amount: 129, status: 'paid' },
  ]);

  const posOrder = (await listMerchantRefillOrders(merchant.id)).find(({ id }) => id === order.id);
  assert.ok(posOrder);
  assert.equal(posOrder.status, hqOrder.status);
  assert.equal(posOrder.productLabel, '菜菜雞');
  assert.equal(posOrder.totalAmount, 129);
  assert.equal(posOrder.paid, true);

  const events = await prisma.financialEvent.findMany({
    where: { refillOrderId: order.id },
    select: { eventType: true, amountTwd: true },
  });
  assert.deepEqual(events, [{ eventType: 'payment_confirmed', amountTwd: 129 }]);
  assert.equal(await prisma.refillAuditLog.count({
    where: { refillOrderId: order.id, action: 'ecpay_payment_paid' },
  }), 1);
  assert.equal(await prisma.automationJob.count({
    where: { jobKey: `line:refill-paid:${order.id}` },
  }), 1);
  assert.equal(externalFetch.mock.callCount(), 0);
});
