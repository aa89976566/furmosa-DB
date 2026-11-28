import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

const databaseUrl = process.env.REFILL_TEST_DATABASE_URL;
const options = { skip: !databaseUrl && 'Requires a dedicated loopback PostgreSQL test database' };

async function verifyPreorder(t: TestContext, orderType: 'first' | 'exchange') {
  const isExchange = orderType === 'exchange';
  const amount = isExchange ? 99 : 129;
  const database = new URL(databaseUrl!);
  assert.equal(process.env.NODE_ENV, 'test');
  assert.ok(['postgres:', 'postgresql:'].includes(database.protocol));
  assert.ok(['127.0.0.1', '[::1]'].includes(database.hostname));
  assert.ok(['/ci', '/refill_test'].includes(database.pathname));
  assert.equal(database.search, '');
  assert.equal(database.hash, '');

  // Set the isolated database before loading any application modules.
  process.env.DATABASE_URL = database.href;
  process.env.DIRECT_URL = database.href;
  process.env.APP_ENV = 'test';
  process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
  const hashKey = 'refill-ci-example-key';
  const hashIV = 'refill-ci-example-iv';
  process.env.ECPAY_MERCHANT_ID = 'refill-ci';
  process.env.ECPAY_HASH_KEY = hashKey;
  process.env.ECPAY_HASH_IV = hashIV;
  process.env.ECPAY_PAYMENT_URL = 'https://checkout.invalid/refill';
  process.env.ECPAY_RETURN_URL = 'https://return.invalid/result';
  process.env.ECPAY_ORDER_RESULT_URL = 'https://return.invalid/callback';
  const outbound = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Outbound requests are disabled for this acceptance test');
  });

  const { prisma } = await import('@/lib/prisma');
  const { createRefillOrder, getRefillOrderForCustomer } = await import('@/lib/refill/service');
  const { getRefillPreorderCatalog } = await import('@/lib/refill/preorder-catalog');
  const { completeRefillDelivery } = await import('@/lib/refill/merchant');
  const { initiateRefillPayment } = await import('@/lib/refill/payment');
  const { generateJarCode } = await import('@/lib/jar-exchange/codes');
  const { generateCheckMacValue } = await import('@/lib/payments/ecpay/check-mac');
  const { POST: paymentCallback } = await import('@/app/api/payments/ecpay/callback/route');

  const key = randomUUID();
  const merchantId = `refill-first-merchant-${key}`;
  const storeId = `refill-first-store-${key}`;
  const flavourId = `refill-first-flavour-${key}`;
  const customerId = `refill-first-customer-${key}`;
  const oldJarId = `refill-exchange-jar-${key}`;
  const oldSerial = isExchange ? generateJarCode() : null;
  let orderId: string | undefined;
  t.after(async () => {
    try {
      if (orderId) {
        await prisma.automationJob.deleteMany({ where: { entityType: 'refill_order', entityId: orderId } });
        await prisma.refillAuditLog.deleteMany({ where: { refillOrderId: orderId } });
        await prisma.refillOrder.deleteMany({ where: { id: orderId } });
      }
      await prisma.refillStockTxn.deleteMany({ where: { storeId, flavourId } });
      await prisma.merchantRefillStock.deleteMany({ where: { storeId, flavourId } });
      if (oldSerial) await prisma.jarCode.deleteMany({ where: { id: oldJarId } });
      await prisma.customer.deleteMany({ where: { id: customerId } });
      await prisma.refillFlavour.deleteMany({ where: { id: flavourId } });
      await prisma.store.deleteMany({ where: { id: storeId } });
      await prisma.merchant.deleteMany({ where: { id: merchantId } });
    } finally {
      await prisma.$disconnect();
    }
  });
  const storeName = `首罐驗收測試店 ${key}`;
  await prisma.$transaction([
    prisma.merchant.create({ data: { id: merchantId, merchantId, name: storeName, types: ['jar_exchange'] } }),
    prisma.store.create({ data: { id: storeId, slug: merchantId.replaceAll('-', '_'), name: storeName, secretToken: key } }),
    prisma.refillFlavour.create({ data: { id: flavourId, code: flavourId, name: '首罐驗收測試口味', weightGrams: 20 } }),
    prisma.customer.create({ data: { id: customerId, customerId, name: '首罐驗收測試會員', storeId, lineUserId: null } }),
    prisma.merchantRefillStock.create({ data: { storeId, flavourId, quantity: 1 } }),
  ]);
  if (oldSerial) {
    await prisma.jarCode.create({ data: {
      id: oldJarId,
      code: oldSerial,
      status: 'used',
      redeemedByCustomerId: customerId,
      redeemedAt: new Date(),
    } });
  }

  const catalog = await getRefillPreorderCatalog(customerId);
  assert.equal(catalog.merchant.id, merchantId);
  assert.deepEqual(catalog.flavours.map((flavour) => flavour.id), [flavourId]);
  const { order } = await createRefillOrder({
    customerId, flavourId, clientAmount: 1, idempotencyKey: key,
  });
  orderId = order.id;
  assert.equal(order.appointmentId, null);
  assert.equal(order.requestedFlavourId, flavourId);
  assert.equal(order.totalAmount, amount);
  assert.equal(order.orderType, orderType);
  assert.equal(order.oldContainerSerial, oldSerial);
  if (oldSerial) {
    const jar = await prisma.jarCode.findUniqueOrThrow({ where: { id: oldJarId } });
    assert.equal(jar.lockedByRefillOrderId, orderId);
  }

  // Exercise checkout creation with fake credentials and an unroutable URL.
  // The signed form stays in this process and is never submitted.
  process.env.APP_ENV = 'production';
  process.env.EXTERNAL_EFFECTS_MODE = 'enabled';
  const checkout = await initiateRefillPayment({ orderId, customerId }).finally(() => {
    process.env.APP_ENV = 'test';
    process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
  });
  assert.equal(checkout.checkout.paymentUrl, 'https://checkout.invalid/refill');
  assert.equal(checkout.checkout.fields.TotalAmount, String(amount));

  const delivery = {
    orderId, merchantId, actorId: `refill-first-staff-${key}`, flavourId,
    quantity: 1, emptyJarConfirmed: isExchange,
  };
  await assert.rejects(completeRefillDelivery(delivery), { code: 'INVALID_STATUS' });

  async function sendCallback(amount: number) {
    const payload = {
      MerchantID: 'refill-ci', MerchantTradeNo: checkout.merchantTradeNo,
      TradeNo: `synthetic-${checkout.merchantTradeNo}`, RtnCode: '1', TradeAmt: String(amount),
    };
    const CheckMacValue = generateCheckMacValue(payload, hashKey, hashIV);
    const response = await paymentCallback(new Request('http://localhost/api/payments/ecpay/callback', {
      method: 'POST',
      body: new URLSearchParams({ ...payload, CheckMacValue }),
    }));
    return response.text();
  }

  assert.equal(await sendCallback(isExchange ? 129 : 99), '0|AmountError');
  assert.equal((await getRefillOrderForCustomer(orderId, customerId)).status, 'payment_pending');
  assert.deepEqual(await Promise.all([sendCallback(amount), sendCallback(amount)]), ['1|OK', '1|OK']);
  assert.equal((await getRefillOrderForCustomer(orderId, customerId)).status, 'paid_waiting_return');
  assert.equal(await prisma.memberPointsLedger.count({ where: { customerId } }), 0);
  if (isExchange) {
    await assert.rejects(
      completeRefillDelivery({ ...delivery, emptyJarConfirmed: false }),
      { code: 'NEED_EMPTY_JAR' },
    );
    const stillReserved = await prisma.merchantRefillStock.findUniqueOrThrow({
      where: { storeId_flavourId: { storeId, flavourId } },
    });
    assert.equal(stillReserved.quantity, 1);
  }

  const deliveries = await Promise.all([
    completeRefillDelivery(delivery),
    completeRefillDelivery(delivery),
  ]);
  assert.deepEqual(deliveries.map((result) => result.repeated).sort(), [false, true]);
  const completed = await getRefillOrderForCustomer(orderId, customerId);
  assert.equal(completed.status, 'completed');
  const deliveredOrder = await prisma.refillOrder.findUniqueOrThrow({ where: { id: orderId } });
  if (isExchange) {
    assert.ok(deliveredOrder.oldContainerReturnedAt);
  } else {
    assert.equal(deliveredOrder.oldContainerReturnedAt, null);
    assert.equal(await prisma.memberPointsLedger.count({ where: { customerId } }), 0);
  }
  assert.equal(deliveredOrder.deliveredFlavourId, flavourId);
  assert.deepEqual(completed.payments.map(({ amount, status }) => ({ amount, status })), [
    { amount, status: 'paid' },
  ]);
  const stock = await prisma.merchantRefillStock.findUniqueOrThrow({
    where: { storeId_flavourId: { storeId, flavourId } },
  });
  assert.equal(stock.quantity, 0);
  const movements = await prisma.refillStockTxn.findMany({
    where: { storeId, flavourId },
    select: { changeQty: true, quantityAfter: true, reason: true },
  });
  assert.deepEqual(movements, [{ changeQty: -1, quantityAfter: 0, reason: 'refill_delivery' }]);
  assert.equal(await prisma.refillAuditLog.count({
    where: { refillOrderId: orderId, action: 'ecpay_payment_paid' },
  }), 1);
  const deliveryAudit = await prisma.refillAuditLog.findMany({
    where: { refillOrderId: orderId, action: 'refill_delivered' },
    select: { actorId: true, merchantId: true, detail: true },
  });
  assert.equal(deliveryAudit.length, 1);
  assert.equal(deliveryAudit[0].actorId, delivery.actorId);
  assert.equal(deliveryAudit[0].merchantId, merchantId);
  assert.equal((deliveryAudit[0].detail as { emptyJarConfirmed: boolean }).emptyJarConfirmed, isExchange);
  assert.equal(outbound.mock.callCount(), 0);
}

test('NT$129 first jar: booked without an appointment, paid by signed test callback and delivered once',
  options, (t) => verifyPreorder(t, 'first'));
test('NT$99 exchange: a reserved LINE jar and confirmed physical return permit one POS delivery',
  options, (t) => verifyPreorder(t, 'exchange'));
