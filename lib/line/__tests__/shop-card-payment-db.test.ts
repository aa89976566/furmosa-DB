import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';

const databaseUrl = process.env.CI === 'true' && process.env.NODE_ENV === 'test'
  ? process.env.DATABASE_URL
  : undefined;

test('LINE card callback records one payment and one notification in the HQ database', {
  skip: databaseUrl ? false : 'requires the isolated CI database',
}, async (t) => {
  const url = new URL(databaseUrl!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');

  const appUrl = 'https://line-shop-ci.example.test';
  const lineUserId = 'U' + '1'.repeat(32);
  const orderNumber = 'LINE-CI-' + randomUUID();
  const merchantId = 'synthetic-merchant';
  const hashKey = 'synthetic-ci-key';
  const hashIV = 'synthetic-ci-iv';
  const settings = {
    APP_ENV: 'production',
    EXTERNAL_EFFECTS_MODE: 'enabled',
    NEXT_PUBLIC_APP_URL: appUrl,
    LINE_SHOP_CARD_PAYMENTS_ENABLED: 'true',
    LINE_SHOP_CARD_LINK_SECRET: 'synthetic-ci-link-secret-do-not-use-outside-tests',
    LINE_CHANNEL_SECRET: 'synthetic-ci-line-secret',
    LINE_CHANNEL_ACCESS_TOKEN: 'synthetic-ci-line-token',
    ECPAY_MERCHANT_ID: merchantId,
    ECPAY_HASH_KEY: hashKey,
    ECPAY_HASH_IV: hashIV,
    ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_RETURN_URL: appUrl + '/return',
    ECPAY_ORDER_RESULT_URL: appUrl + '/result',
  };
  const previous = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);

  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    assert.equal(input, 'https://api.line.me/v2/bot/message/push');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-ci-line-token');
    sent.push(JSON.parse(String(init?.body)));
    return new Response('{}', { status: 200 });
  });

  const { prisma } = await import('@/lib/prisma');
  let orderId: string | undefined;
  t.after(async () => {
    try {
      if (orderId) {
        await prisma.automationJob.deleteMany({ where: { entityId: orderId } });
        await prisma.lineShopPayment.deleteMany({ where: { orderId } });
        await prisma.order.delete({ where: { id: orderId } });
      }
    } finally {
      await prisma.$disconnect();
    }
  });

  const { registerLineShopPayment, lineShopPaymentUrl, startLineShopCardPayment } =
    await import('@/lib/line/shop-card-payment-service');
  const { POST } = await import('@/app/api/payments/ecpay/line-shop/callback/route');
  const order = await prisma.order.create({
    data: { orderNumber, source: 'line', externalStore: 'line-chat', subtotal: 304, shippingFee: 60, total: 364 },
  });
  orderId = order.id;
  await registerLineShopPayment(prisma, order, lineUserId);
  const payment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  const link = lineShopPaymentUrl(payment);
  assert.ok(link);
  const token = new URL(link).searchParams.get('token');
  assert.ok(token);
  const checkout = await startLineShopCardPayment(token);
  assert.equal(checkout?.fields.TotalAmount, '364');

  const providerTradeNo = 'ci-' + randomUUID();
  function notice(overrides: Record<string, string> = {}) {
    const fields = {
      MerchantID: merchantId, MerchantTradeNo: payment.merchantTradeNo, TradeNo: providerTradeNo,
      TradeAmt: '364', RtnCode: '1', SimulatePaid: '0', ...overrides,
    };
    return { ...fields, CheckMacValue: generateCheckMacValue(fields, hashKey, hashIV) };
  }
  async function callback(fields: Record<string, string>) {
    const request = new Request(appUrl + '/api/payments/ecpay/line-shop/callback', {
      method: 'POST', body: new URLSearchParams(fields),
    });
    const response = await POST(request);
    assert.equal(response.status, 200);
    return response.text();
  }

  assert.equal(await callback({ ...notice(), TradeAmt: '1' }), '0|InvalidPayment');
  assert.equal(await callback(notice({ TradeAmt: '1' })), '0|InvalidPayment');
  assert.equal(await callback(notice({ SimulatePaid: '1' })), '1|OK');
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus, 'unpaid');
  assert.deepEqual(sent, []);

  assert.deepEqual(await Promise.all([callback(notice()), callback(notice())]), ['1|OK', '1|OK']);
  const recordedOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(recordedOrder.paymentStatus, 'paid');
  assert.equal(recordedOrder.shippingFeeType, 'prepaid');
  assert.equal(recordedOrder.fulfillmentStatus, 'pending');
  assert.equal(recordedOrder.total, 364);
  const recordedPayment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  assert.equal(recordedPayment.status, 'paid');
  assert.ok(recordedOrder.paidAt);
  assert.deepEqual(recordedOrder.paidAt, recordedPayment.paidAt);
  assert.equal(recordedPayment.providerTradeNo, providerTradeNo);

  const jobs = await prisma.automationJob.findMany({ where: { entityId: orderId } });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'completed');
  assert.equal(jobs[0].attempts, 1);
  assert.deepEqual(sent, [{
    to: lineUserId,
    messages: [{ type: 'text', text: `訂單 ${orderNumber} 已收到 NT$364，我們會接續處理。` }],
  }]);
});
