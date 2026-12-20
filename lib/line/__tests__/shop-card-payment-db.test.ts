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
  let tradeStatus = '0';
  let queried = 0;
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    if (input === 'https://payment.ecpay.com.tw/Cashier/QueryTradeInfo/V5') {
      queried += 1;
      assert.equal(init?.method, 'POST');
      const request = new URLSearchParams(String(init?.body));
      assert.equal(request.get('MerchantID'), merchantId);
      assert.ok(request.get('CheckMacValue'));
      const values = {
        MerchantID: merchantId,
        MerchantTradeNo: request.get('MerchantTradeNo')!,
        TradeAmt: '364',
        TradeStatus: tradeStatus,
      };
      return new Response(new URLSearchParams({
        ...values, CheckMacValue: generateCheckMacValue(values, hashKey, hashIV),
      }));
    }
    assert.equal(input, 'https://api.line.me/v2/bot/message/push');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-ci-line-token');
    sent.push(JSON.parse(String(init?.body)));
    return new Response('{}', { status: 200 });
  });

  const { prisma } = await import('@/lib/prisma');
  let orderId: string | undefined;
  const sku = 'CI-' + randomUUID();
  t.after(async () => {
    try {
      if (orderId) {
        await prisma.shipment.deleteMany({ where: { orderId } });
        await prisma.automationJob.deleteMany({ where: { entityId: orderId } });
        await prisma.lineShopPaymentAttempt.deleteMany({ where: { payment: { orderId } } });
        await prisma.lineShopPayment.deleteMany({ where: { orderId } });
        await prisma.order.delete({ where: { id: orderId } });
      }
      await prisma.product.deleteMany({ where: { sku } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const { registerLineShopPayment, lineShopPaymentUrl, startLineShopCardPayment } =
    await import('@/lib/line/shop-card-payment-service');
  const { POST } = await import('@/app/api/payments/ecpay/line-shop/callback/route');
  const product = await prisma.product.create({ data: { productId: sku, sku, name: 'CI 商品', price: 152 } });
  const order = await prisma.order.create({
    data: {
      orderNumber, source: 'line', externalStore: 'line-chat', subtotal: 304, shippingFee: 60, total: 364,
      note: '收件人：測試收件人\n手機：0900000000',
      shippingMethod: 'convenience', cvsBrand: '711', shippingAddress: 'CI 門市 123456',
      items: { create: { productId: product.id, productName: product.name, sku,
        quantity: 2, unitPrice: 152, subtotal: 304, variantKey: 'CI-large', weightGrams: 50 } },
    },
  });
  orderId = order.id;
  await registerLineShopPayment(prisma, order, lineUserId);
  const payment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  const link = lineShopPaymentUrl(payment);
  assert.ok(link);
  const token = new URL(link).searchParams.get('token');
  assert.ok(token);
  const starts = await Promise.all([startLineShopCardPayment(token), startLineShopCardPayment(token)]);
  assert.equal(starts.filter(result => result?.kind === 'pending').length, 1);
  const checkout = starts.find(result => result?.kind === 'checkout');
  assert.equal(checkout?.form.fields.TotalAmount, '364');
  assert.equal(checkout?.form.fields.MerchantTradeNo, payment.merchantTradeNo);
  assert.equal(queried, 0);

  const age = new Date(Date.now() - 11 * 60 * 1000);
  await prisma.lineShopPaymentAttempt.update({
    where: { merchantTradeNo: payment.merchantTradeNo }, data: { createdAt: age },
  });
  assert.equal((await startLineShopCardPayment(token))?.kind, 'pending');
  assert.equal(queried, 1);
  assert.equal((await startLineShopCardPayment(token))?.kind, 'pending');
  assert.equal(queried, 1);
  assert.equal(await prisma.lineShopPaymentAttempt.count({ where: { paymentId: payment.id } }), 1);

  tradeStatus = '10200095';
  await prisma.lineShopPaymentAttempt.update({
    where: { merchantTradeNo: payment.merchantTradeNo }, data: { checkedAt: age },
  });
  const resumed = await startLineShopCardPayment(token);
  assert.equal(resumed?.kind, 'checkout');
  if (resumed?.kind !== 'checkout') throw new Error('Expected to resume the existing order');
  const retryTradeNo = resumed.form.fields.MerchantTradeNo;
  assert.notEqual(retryTradeNo, payment.merchantTradeNo);
  assert.equal(resumed.form.fields.TotalAmount, '364');
  assert.equal(queried, 2);
  assert.equal(await prisma.lineShopPayment.count({ where: { orderId } }), 1);
  assert.equal((await prisma.lineShopPaymentAttempt.findUniqueOrThrow({
    where: { merchantTradeNo: payment.merchantTradeNo },
  })).status, 'closed_unpaid');

  const providerTradeNo = 'ci-' + randomUUID();
  function notice(overrides: Record<string, string> = {}) {
    const fields = {
      MerchantID: merchantId, MerchantTradeNo: retryTradeNo, TradeNo: providerTradeNo,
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
  assert.equal(await prisma.shipment.count({ where: { orderId } }), 0);
  assert.deepEqual(sent, []);

  assert.deepEqual(await Promise.all([callback(notice()), callback(notice())]), ['1|OK', '1|OK']);
  const recordedOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(recordedOrder.paymentStatus, 'paid');
  assert.equal(recordedOrder.status, 'confirmed');
  const shipments = await prisma.shipment.findMany({ where: { orderId }, include: { items: true } });
  assert.equal(shipments.length, 1);
  assert.equal(shipments[0].status, 'pending');
  assert.equal(shipments[0].type, 'customer_order');
  assert.equal(shipments[0].carrier, '7-11');
  assert.equal(shipments[0].recipientAddress, 'CI 門市 123456');
  assert.match(shipments[0].notes ?? '', /信用卡已付款/);
  assert.deepEqual(shipments[0].items.map(i => [i.productId, i.quantity, i.variantKey, i.weightGrams]),
    [[product.id, 2, 'CI-large', 50]]);
  assert.equal(recordedOrder.shippingFeeType, 'prepaid');
  assert.equal(recordedOrder.fulfillmentStatus, 'pending');
  assert.equal(recordedOrder.total, 364);
  const recordedPayment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  assert.equal(recordedPayment.status, 'paid');
  assert.ok(recordedOrder.paidAt);
  assert.deepEqual(recordedOrder.paidAt, recordedPayment.paidAt);
  assert.equal(recordedPayment.providerTradeNo, providerTradeNo);
  assert.equal((await prisma.lineShopPaymentAttempt.findUniqueOrThrow({
    where: { merchantTradeNo: retryTradeNo },
  })).status, 'paid');
  assert.equal((await startLineShopCardPayment(token))?.kind, 'paid');

  const jobs = await prisma.automationJob.findMany({ where: { entityId: orderId } });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'completed');
  assert.equal(jobs[0].attempts, 1);
  assert.deepEqual(sent, [{
    to: lineUserId,
    messages: [{ type: 'text', text: `訂單 ${orderNumber} 已收到 NT$364，我們會接續處理。` }],
  }]);
});
