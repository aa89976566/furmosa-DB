import 'next/dist/server/node-environment-baseline';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { NextRequest } from 'next/server';
import { refillPickupView } from '@/lib/pos/refill-view';
import { getRefillOrderStep, getRefillPickupCopy } from '@/lib/refill/copy';
import { selectRefillOrderToResume } from '@/lib/refill/liff-navigation';

const databaseUrl = process.env.REFILL_TEST_DATABASE_URL;
const prelinkSerialFixture = process.env.REFILL_SERIAL_ACCEPTANCE === 'linked-fixture';
const checkSerialAccounting = process.env.REFILL_SERIAL_ACCEPTANCE === '1' || prelinkSerialFixture;
if (checkSerialAccounting) assert.ok(databaseUrl, 'Serial acceptance requires an isolated test database');
const options = { skip: !databaseUrl && 'Requires a dedicated loopback PostgreSQL test database' };

async function verifyPreorder(
  t: TestContext,
  scenario: 'first' | 'exchange' | 'topup' | 'store_topup' | 'keep',
  previousPosAward = false,
) {
  const isExchange = scenario !== 'first';
  const storeTopup = scenario === 'store_topup';
  const topup = scenario === 'topup' || storeTopup;
  const orderType = isExchange ? 'exchange' : 'first';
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
  process.env.NEXT_PUBLIC_APP_URL = 'https://return.invalid';
  const key = randomUUID();
  const lineUserId = `U${key.replaceAll('-', '')}`;
  const idToken = `refill-test-${key}`;
  const lineSecret = 'refill-ci-fake-line-secret';
  process.env.LINE_CHANNEL_SECRET = lineSecret;
  process.env.LINE_LIFF_ID_REFILL = '1234567890-refilltest';
  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'refill-ci-fake-line-token';
  const linePushes: unknown[] = [];
  const lineReplies: { replyToken: string; messages: { type: string; text?: string; altText?: string }[] }[] = [];
  const outbound = t.mock.method(globalThis, 'fetch', async (url: unknown, init?: RequestInit) => {
    assert.equal(init?.method, 'POST');
    if (url === 'https://api.line.me/oauth2/v2.1/verify') {
      const tokenParams = new URLSearchParams(String(init?.body));
      assert.equal(tokenParams.get('client_id'), '1234567890');
      if (tokenParams.get('id_token') !== idToken) {
        return Response.json({ error_description: 'invalid id token' }, { status: 400 });
      }
      return Response.json({ sub: lineUserId });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer refill-ci-fake-line-token');
    assert.equal(typeof init?.body, 'string');
    const body = JSON.parse(init?.body as string);
    switch (url) {
      case 'https://api.line.me/v2/bot/message/push':
        assert.equal(body.to, lineUserId);
        linePushes.push(body.messages);
        break;
      case 'https://api.line.me/v2/bot/message/reply':
        lineReplies.push(body);
        break;
      case 'https://api.line.me/v2/bot/chat/loading/start':
        assert.equal(body.chatId, lineUserId);
        break;
      default:
        assert.fail(`Unexpected outbound URL in isolated refill test: ${String(url)}`);
    }
    return new Response('{}');
  });

  const { prisma } = await import('@/lib/prisma');
  const { createRefillOrder, getRefillEligibility, getRefillOrderForCustomer } = await import('@/lib/refill/service');
  const { getRefillPreorderCatalog } = await import('@/lib/refill/preorder-catalog');
  const { completeRefillDelivery, listMerchantRefillOrders, markMissingContainer, recordMerchantRefillTopup } = await import('@/lib/refill/merchant');
  const { initiateRefillPayment } = await import('@/lib/refill/payment');
  const { generateJarCode } = await import('@/lib/jar-exchange/codes');
  const { redeemJarCode } = await import('@/lib/jar-exchange/redeem-code');
  const { generateCheckMacValue } = await import('@/lib/payments/ecpay/check-mac');
  const { POST: paymentCallback } = await import('@/app/api/payments/ecpay/callback/route');
  const { GET: browserBack, POST: browserResult } = await import('@/app/api/payments/ecpay/return/route');

  const merchantId = `refill-first-merchant-${key}`;
  const storeId = `refill-first-store-${key}`;
  const flavourId = `refill-first-flavour-${key}`;
  const customerId = `refill-first-customer-${key}`;
  const anotherMemberId = `refill-wrong-member-${key}`;
  const oldJarId = `refill-exchange-jar-${key}`;
  const oldSerial = isExchange ? generateJarCode() : null;
  const newJarId = `refill-pickup-jar-${key}`;
  const jarSku = `refill-pickup-sku-${key}`;
  const sourceSku = `refill-pickup-source-${key}`;
  const otherMerchantId = `refill-other-merchant-${key}`;
  const otherStoreId = `refill-other-store-${key}`;
  const otherCustomerId = `refill-other-customer-${key}`;
  t.after(async () => {
    try {
      // Posted sales and stock ledgers are immutable. Keep failed fixtures in the disposable database.
      if (checkSerialAccounting && await prisma.order.count({
        where: { customerId: { in: [customerId, anotherMemberId] }, source: 'jar_exchange' },
      })) return;
      const fixtureOrders = await prisma.refillOrder.findMany({ where: { customerId }, select: { id: true } });
      const ids = fixtureOrders.map(({ id }) => id);
      if (ids.length) {
        await prisma.automationJob.deleteMany({ where: { entityType: 'refill_order', entityId: { in: ids } } });
        await prisma.refillAuditLog.deleteMany({ where: { refillOrderId: { in: ids } } });
        await prisma.refillOrder.deleteMany({ where: { id: { in: ids } } });
      }
      await prisma.refillStockTxn.deleteMany({ where: { storeId, flavourId } });
      await prisma.merchantRefillStock.deleteMany({ where: { storeId, flavourId } });
      if (scenario === 'keep') {
        await prisma.merchantRefillStock.deleteMany({ where: { storeId: otherStoreId, flavourId } });
        await prisma.customer.deleteMany({ where: { id: otherCustomerId } });
        await prisma.store.deleteMany({ where: { id: otherStoreId } });
        await prisma.merchant.deleteMany({ where: { id: otherMerchantId } });
      }
      if (oldSerial) await prisma.jarCode.deleteMany({ where: { id: oldJarId } });
      if (checkSerialAccounting) {
        await prisma.jarCode.deleteMany({ where: { id: newJarId } });
        await prisma.productBundleComponent.deleteMany({ where: { componentProductId: sourceSku } });
        await prisma.product.deleteMany({ where: { sku: jarSku } });
        await prisma.inventoryBalance.deleteMany({ where: { productId: sourceSku } });
        await prisma.product.deleteMany({ where: { id: sourceSku } });
      }
      await prisma.customer.deleteMany({ where: { id: { in: [customerId, anotherMemberId] } } });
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
    prisma.refillFlavour.create({ data: { id: flavourId, code: flavourId, name: scenario === 'first' ? '棒棒牛' : topup ? '脆脆鴨' : '棒棒雞', weightGrams: 20 } }),
    prisma.customer.create({ data: { id: customerId, customerId, name: '首罐驗收測試會員', storeId, lineUserId: null } }),
    prisma.merchantRefillStock.create({ data: { storeId, flavourId, quantity: 1 } }),
  ]);
  if (scenario === 'keep') {
    const otherStoreName = `隔離驗收對照店 ${key}`;
    await prisma.$transaction([
      prisma.merchant.create({
        data: { id: otherMerchantId, merchantId: otherMerchantId, name: otherStoreName, types: ['jar_exchange'] },
      }),
      prisma.store.create({
        data: { id: otherStoreId, slug: otherMerchantId.replaceAll('-', '_'), name: otherStoreName, secretToken: key },
      }),
      prisma.customer.create({
        data: { id: otherCustomerId, customerId: otherCustomerId, name: '對照店測試會員', storeId: otherStoreId },
      }),
      prisma.merchantRefillStock.create({ data: { storeId: otherStoreId, flavourId, quantity: 1 } }),
    ]);
  }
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
  const orderId = order.id;
  assert.equal(order.appointmentId, null);
  assert.equal(order.requestedFlavourId, flavourId);
  assert.equal(order.totalAmount, amount);
  assert.equal(getRefillOrderStep(order.status, false), 'confirm_preorder');
  assert.equal(order.orderType, orderType);
  assert.equal(order.oldContainerSerial, oldSerial);
  assert.deepEqual((await getRefillPreorderCatalog(customerId)).flavours, [],
    'the last jar is reserved and must not be offered in the preorder catalog');
  const lookup = { customerId, customerName: '首罐驗收測試會員' };
  const draftOrders = (await getRefillEligibility(lookup)).openOrders;
  assert.equal(selectRefillOrderToResume(draftOrders, true)?.id, orderId);
  if (oldSerial) {
    const jar = await prisma.jarCode.findUniqueOrThrow({ where: { id: oldJarId } });
    assert.equal(jar.lockedByRefillOrderId, orderId);
  }

  // The signed checkout form is never submitted. Any LINE push is intercepted above.
  async function withSimulatedExternalEffects<T>(run: () => Promise<T>) {
    process.env.APP_ENV = 'production';
    process.env.EXTERNAL_EFFECTS_MODE = 'enabled';
    try {
      return await run();
    } finally {
      process.env.APP_ENV = 'test';
      process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
    }
  }
  const [checkout, repeatedCheckout] = await withSimulatedExternalEffects(() => Promise.all([
    initiateRefillPayment({ orderId, customerId }),
    initiateRefillPayment({ orderId, customerId }),
  ]));
  assert.deepEqual(repeatedCheckout, checkout);
  assert.equal(await prisma.paymentOrder.count({ where: { refillOrderId: orderId, purpose: 'refill' } }), 1);
  assert.equal(checkout.checkout.paymentUrl, 'https://checkout.invalid/refill');
  assert.equal(checkout.checkout.fields.TotalAmount, String(amount));
  const baseBack = await browserBack(new Request(checkout.checkout.fields.ClientBackURL));
  assert.equal(baseBack.status, 303);
  assert.equal(baseBack.headers.get('location'), `https://return.invalid/liff/refill?orderId=${orderId}`);
  const pendingBase = await getRefillOrderForCustomer(orderId, customerId);
  assert.equal(pendingBase.status, 'payment_pending');
  assert.equal(getRefillOrderStep(pendingBase.status, false), 'confirm_preorder');
  assert.equal(getRefillOrderStep(pendingBase.status, true), 'confirming');
  const pendingOrders = (await getRefillEligibility(lookup)).openOrders;
  assert.equal(selectRefillOrderToResume(pendingOrders, true)?.status, 'payment_pending');
  assert.equal(selectRefillOrderToResume(pendingOrders, true)?.id, orderId);

  const delivery = {
    orderId, merchantId, actorId: `refill-first-staff-${key}`, flavourId,
    quantity: 1, emptyJarConfirmed: isExchange && !topup,
  };
  await assert.rejects(completeRefillDelivery(delivery), { code: 'INVALID_STATUS' });

  async function sendCallback(amount: number, tradeNo = checkout.merchantTradeNo, rtnCode = '1') {
    const payload = {
      MerchantID: 'refill-ci', MerchantTradeNo: tradeNo,
      TradeNo: `synthetic-${tradeNo}`, RtnCode: rtnCode, TradeAmt: String(amount),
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
  let winningTradeNo = checkout.merchantTradeNo;
  if (!isExchange) {
    assert.equal(await sendCallback(amount, winningTradeNo, '0'), '1|OK');
    const failedOrders = (await getRefillEligibility(lookup)).openOrders;
    assert.equal(selectRefillOrderToResume(failedOrders, true)?.status, 'payment_failed');
    assert.equal(selectRefillOrderToResume(failedOrders, true)?.id, orderId);
    assert.deepEqual((await getRefillPreorderCatalog(customerId)).flavours, [],
      'a failed payment that can still be retried retains its reservation');
    const retry = await withSimulatedExternalEffects(() => initiateRefillPayment({ orderId, customerId }));
    assert.notEqual(retry.merchantTradeNo, winningTradeNo);
    assert.equal(retry.checkout.fields.CustomField1, orderId);
    winningTradeNo = retry.merchantTradeNo;
  }
  assert.deepEqual(await Promise.all([
    sendCallback(amount, winningTradeNo), sendCallback(amount, winningTradeNo),
  ]), ['1|OK', '1|OK']);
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

  if (scenario === 'keep') {
    const { actorId } = delivery;
    const missing = { orderId, merchantId, actorId, choice: 'keep' as const, reason: 'not_brought' as const };
    const markings = await Promise.all([markMissingContainer(missing), markMissingContainer(missing)]);
    assert.ok(markings.every((marking) => marking.status === 'paid_waiting_return'));
    const audit = await prisma.refillAuditLog.findMany({
      where: { refillOrderId: orderId, action: 'missing_container_keep' },
      select: { actorId: true, merchantId: true, createdAt: true, detail: true },
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorId, actorId);
    assert.equal(audit[0].merchantId, merchantId);
    assert.deepEqual(audit[0].detail, { reason: 'not_brought' });
    await assert.rejects(
      createRefillOrder({ customerId, flavourId, idempotencyKey: `${key}-new-order` }),
      { code: 'INSUFFICIENT_STOCK' },
    );
    assert.equal(await prisma.refillStockTxn.count({ where: { storeId, flavourId } }), 0);
    assert.equal(await prisma.memberPointsLedger.count({ where: { customerId } }), 0);

    // Reopen the original order the next day. This does not model a pickup expiry policy.
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 24 * 60 * 60 * 1000 });
    const eligibility = await getRefillEligibility({ customerId, customerName: '首罐驗收測試會員' });
    assert.deepEqual(eligibility.openOrders, [{
      id: orderId, status: 'paid_waiting_return', totalAmount: 99, appointmentId: null, merchantId,
    }]);
    const held = await prisma.jarCode.findUniqueOrThrow({ where: { id: oldJarId } });
    assert.equal(held.lockedByRefillOrderId, orderId);
    assert.deepEqual((await getRefillPreorderCatalog(customerId)).flavours, [],
      'a later pickup retains the stock reservation');
    const otherCatalog = await getRefillPreorderCatalog(otherCustomerId);
    assert.equal(otherCatalog.merchant.id, otherMerchantId);
    assert.deepEqual(otherCatalog.flavours.map(({ id }) => id), [flavourId],
      'a reservation does not reduce availability at a different pickup store');
    await assert.rejects(
      completeRefillDelivery({ ...delivery, emptyJarConfirmed: false }),
      { code: 'NEED_EMPTY_JAR' },
    );
  }

  if (topup) {
    const { actorId } = delivery;
    const missing = { orderId, merchantId, actorId, choice: 'topup' as const, reason: 'not_eligible' as const };
    const markings = await Promise.all([markMissingContainer(missing), markMissingContainer(missing)]);
    assert.ok(markings.every((marking) => marking.status === 'awaiting_extra_payment'));
    const audit = await prisma.refillAuditLog.findMany({
      where: { refillOrderId: orderId, action: 'missing_container_topup' },
      select: { actorId: true, merchantId: true, createdAt: true, detail: true },
    });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorId, actorId);
    assert.equal(audit[0].merchantId, merchantId);
    assert.ok(audit[0].createdAt instanceof Date);
    assert.deepEqual(audit[0].detail, { reason: 'not_eligible' });
    const oldOrder = await getRefillOrderForCustomer(orderId, customerId);
    assert.equal(oldOrder.missingContainerNote, '空罐驗收不符，改補差額');
    await assert.rejects(completeRefillDelivery({ ...delivery, emptyJarConfirmed: true }), { code: 'INVALID_STATUS' });

    const topupRequest = { orderId, customerId, purpose: 'extra_topup' as const };
    const merchantTopup = { orderId, merchantId, actorId };
    if (storeTopup) {
      await assert.rejects(recordMerchantRefillTopup({ ...merchantTopup, merchantId: otherMerchantId, action: 'reserve' }), { code: 'ORDER_NOT_FOUND' });
      await assert.rejects(recordMerchantRefillTopup({ ...merchantTopup, action: 'confirm' }), { code: 'TOPUP_NOT_RESERVED' });
      const reservations = await Promise.all([
        recordMerchantRefillTopup({ ...merchantTopup, action: 'reserve' }),
        recordMerchantRefillTopup({ ...merchantTopup, action: 'reserve' }),
      ]);
      assert.deepEqual(reservations.map(result => result.repeated).sort(), [false, true]);
      await assert.rejects(withSimulatedExternalEffects(() => initiateRefillPayment(topupRequest)), { code: 'TOPUP_PAYMENT_REVIEW_REQUIRED' });
      await assert.rejects(completeRefillDelivery(delivery), { code: 'INVALID_STATUS' });
      const payments = await Promise.all([
        recordMerchantRefillTopup({ ...merchantTopup, action: 'confirm' }),
        recordMerchantRefillTopup({ ...merchantTopup, action: 'confirm' }),
      ]);
      assert.deepEqual(payments.map(result => result.repeated).sort(), [false, true]);
      const cash = await prisma.paymentOrder.findMany({
        where: { refillOrderId: orderId, purpose: 'extra_topup' },
        select: { provider: true, status: true, amount: true },
      });
      assert.deepEqual(cash, [{ provider: 'store_cash', status: 'paid', amount: 30 }]);
      const { classifyPaymentOrder, summarizeStoreLedger } = await import('@/lib/pos/store-ledger');
      const entry = classifyPaymentOrder({
        ...cash[0], id: 'cash-fixture', purpose: 'extra_topup', paidAt: new Date(), createdAt: new Date(),
        refillOrderId: orderId, refillDisplay: orderId, refillOrderType: 'exchange', customerId,
        customerName: '測試會員', jarSerial: oldSerial, storeId,
      });
      assert.ok(entry);
      assert.equal(summarizeStoreLedger([entry]).storeOwesFurmosa, 30);
    } else {
      const [extraCheckout, retryCheckout] = await withSimulatedExternalEffects(() => Promise.all([
        initiateRefillPayment(topupRequest),
        initiateRefillPayment(topupRequest),
      ]));
      await assert.rejects(recordMerchantRefillTopup({ ...merchantTopup, action: 'reserve' }), { code: 'TOPUP_PAYMENT_REVIEW_REQUIRED' });
      assert.equal(extraCheckout.checkout.fields.TotalAmount, '30');
      assert.equal(extraCheckout.paymentOrderId, retryCheckout.paymentOrderId);
      assert.equal(extraCheckout.merchantTradeNo, retryCheckout.merchantTradeNo);
      const backUrl = new URL(extraCheckout.checkout.fields.ClientBackURL);
      assert.equal(backUrl.searchParams.get('orderId'), orderId);
      const backResponse = await browserBack(new Request(backUrl));
      assert.equal(backResponse.status, 303);
      assert.equal(backResponse.headers.get('location'), `https://return.invalid/liff/refill?orderId=${orderId}`);
      assert.equal((await getRefillOrderForCustomer(orderId, customerId)).status, 'awaiting_extra_payment');

      assert.equal(await sendCallback(29, extraCheckout.merchantTradeNo), '0|AmountError');
      await assert.rejects(completeRefillDelivery(delivery), { code: 'INVALID_STATUS' });
      const pending = await getRefillOrderForCustomer(orderId, customerId);
      assert.equal(pending.totalAmount, 99);
      assert.equal(pending.status, 'awaiting_extra_payment');
      const pendingPosOrder = (await listMerchantRefillOrders(merchantId)).find((order) => order.id === orderId);
      assert.ok(pendingPosOrder);
      const pendingPosPickup = refillPickupView(pendingPosOrder);
      assert.equal(pendingPosPickup.priceLabel, '已付 NT$99・待補 NT$30');
      assert.equal(pendingPosPickup.canFulfill, false);
      const held = await prisma.jarCode.findUniqueOrThrow({ where: { id: oldJarId } });
      assert.equal(held.lockedByRefillOrderId, orderId);

      assert.deepEqual(await Promise.all([
        sendCallback(30, extraCheckout.merchantTradeNo),
        sendCallback(30, extraCheckout.merchantTradeNo),
      ]), ['1|OK', '1|OK']);
      const browserFields = {
        MerchantID: 'refill-ci', MerchantTradeNo: extraCheckout.merchantTradeNo,
        TradeNo: `synthetic-${extraCheckout.merchantTradeNo}`,
        RtnCode: '1', TradeAmt: '30', CustomField1: orderId,
      };
      const returnResponse = await browserResult(new Request(extraCheckout.checkout.fields.OrderResultURL, {
        method: 'POST',
        body: new URLSearchParams({
          ...browserFields, CheckMacValue: generateCheckMacValue(browserFields, hashKey, hashIV),
        }),
      }));
      assert.equal(returnResponse.status, 303);
      assert.equal(returnResponse.headers.get('location'), `https://return.invalid/liff/refill?orderId=${orderId}&paid=1`);
    }
    const { loadStoreLedger } = await import('@/lib/pos/load-store-ledger');
    const { buildTaipeiRefillSummaryRange } = await import('@/lib/refill/merchant-dashboard');
    const periodStart = buildTaipeiRefillSummaryRange().monthStartedAt;
    const periodEnd = new Date();
    const [ownLedger, otherLedger] = await Promise.all([
      loadStoreLedger({ merchantId, periodStart, periodEnd }),
      loadStoreLedger({ merchantId: otherMerchantId, periodStart, periodEnd }),
    ]);
    const ownTopup = ownLedger.entries.filter(entry =>
      entry.relatedOrderId === orderId && entry.transactionType === 'EMPTY_JAR_SURCHARGE');
    assert.equal(ownTopup.length, 1);
    assert.equal(ownTopup[0].amount, 30);
    assert.equal(ownTopup[0].paymentCollector, storeTopup ? 'STORE' : 'FURMOSA');
    assert.equal(ownTopup[0].fundDirection, storeTopup ? 'STORE_TO_FURMOSA' : 'NO_SETTLEMENT');
    assert.equal(otherLedger.entries.some(entry => entry.relatedOrderId === orderId), false);
    const pickup = await getRefillOrderForCustomer(orderId, customerId);
    assert.equal(pickup.id, orderId);
    assert.equal(pickup.totalAmount, 129);
    assert.equal(pickup.status, 'paid_waiting_return');
    assert.equal(pickup.deliveryMode, 'first');
    assert.equal(pickup.missingContainerNote, '空罐驗收不符，改補差額；已補差額');
    const released = await prisma.jarCode.findUniqueOrThrow({ where: { id: oldJarId } });
    assert.equal(released.lockedByRefillOrderId, null);
    assert.equal(released.status, 'used');
    assert.equal(released.returnedAt, null);
  }

  assert.equal(outbound.mock.callCount(), 0);
  const dueForPickup = await getRefillOrderForCustomer(orderId, customerId);
  const pickupCopy = getRefillPickupCopy(dueForPickup);
  assert.equal(pickupCopy.statusLabel, '等待到店領取');
  assert.match(pickupCopy.message, topup ? /^補款已確認/ : isExchange ? /^記得帶完整空罐/ : /^這次是第一罐/);
  const posOrder = (await listMerchantRefillOrders(merchantId)).find((order) => order.id === orderId);
  assert.ok(posOrder);
  const posPickup = refillPickupView(posOrder);
  const expectedPosPrice = {
    first: '首罐 NT$129', exchange: '續罐 NT$99', keep: '續罐 NT$99', topup: '已補差額・共付 NT$129', store_topup: '已補差額・共付 NT$129',
  };
  assert.equal(posPickup.priceLabel, expectedPosPrice[scenario]);
  assert.equal(posPickup.canFulfill, true);
  assert.equal(posPickup.skipOldJar, !isExchange || topup);
  await prisma.customer.update({ where: { id: customerId }, data: { lineUserId } });
  const [firstDelivery, repeatedDelivery, ...lineReplays] = await withSimulatedExternalEffects(() =>
    Promise.all([
      completeRefillDelivery(delivery),
      completeRefillDelivery(delivery),
      ...(oldSerial ? [redeemJarCode(customerId, oldSerial), redeemJarCode(customerId, oldSerial)] : []),
    ] as const),
  );
  assert.deepEqual([firstDelivery.repeated, repeatedDelivery.repeated].sort(), [false, true]);
  if (oldSerial) {
    // This is the old jar already registered in LINE. A new jar code is a separate flow.
    assert.deepEqual(lineReplays, [
      { ok: false, error: '序號已使用', status: 409 },
      { ok: false, error: '序號已使用', status: 409 },
    ]);
  }
  assert.equal(await prisma.memberPointsLedger.count({ where: { customerId, sourceType: 'refill_completed', sourceRefId: orderId, pointsChange: 1 } }), 1);
  const completed = await getRefillOrderForCustomer(orderId, customerId);
  assert.equal(completed.status, 'completed');
  assert.equal(getRefillOrderStep(completed.status, false), 'success');
  assert.deepEqual(getRefillPickupCopy(completed), {
    title: '換罐完成',
    statusLabel: '換罐完成',
    message: '這筆訂單已完成交付。',
  });
  const deliveredOrder = await prisma.refillOrder.findUniqueOrThrow({ where: { id: orderId } });
  if (isExchange && !topup) {
    assert.ok(deliveredOrder.oldContainerReturnedAt);
  } else {
    assert.equal(deliveredOrder.oldContainerReturnedAt, null);
  }
  assert.equal(deliveredOrder.deliveredFlavourId, flavourId);
  const failedPayments = completed.payments.filter(({ status }) => status === 'failed');
  assert.equal(failedPayments.length, isExchange ? 0 : 1);
  const payments = completed.payments.filter(({ status }) => status !== 'failed')
    .map(({ amount, status }) => ({ amount, status }));
  assert.deepEqual(payments.sort((a, b) => a.amount - b.amount), topup
    ? [{ amount: 30, status: 'paid' }, { amount: 99, status: 'paid' }]
    : [{ amount, status: 'paid' }]);
  assert.equal(await prisma.refillOrder.count({ where: { customerId } }), 1);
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
  }), topup && !storeTopup ? 2 : 1);
  const deliveryAudit = await prisma.refillAuditLog.findMany({
    where: { refillOrderId: orderId, action: 'refill_delivered' },
    select: { actorId: true, merchantId: true, detail: true },
  });
  assert.equal(deliveryAudit.length, 1);
  assert.equal(deliveryAudit[0].actorId, delivery.actorId);
  assert.equal(deliveryAudit[0].merchantId, merchantId);
  assert.equal((deliveryAudit[0].detail as { emptyJarConfirmed: boolean }).emptyJarConfirmed, isExchange && !topup);
  const pointsInstruction = '這次 +1 點，目前有 1 點';
  assert.equal(outbound.mock.callCount(), 1);
  assert.deepEqual(linePushes, [[{
    type: 'text',
    text: [
      '換罐完成 🎉',
      '毛孩 的新罐已經領到',
      '',
      `領取店家｜${storeName}`,
      pointsInstruction,
      '請開啟這筆訂單，輸入新罐底部的 8 位序號。',
      '',
      '下次要換罐，直接打「我要換罐」就好',
    ].join('\n'),
    quickReply: { items: [{
      type: 'action',
      action: { type: 'uri', label: '登錄新罐', uri: `https://liff.line.me/1234567890-refilltest?orderId=${orderId}&paid=1` },
    }] },
  }]]);

  if (!checkSerialAccounting) return;

  // Use a priced jar with a valid recipe, so accounting and HQ deductions are exercised.
  const warehouse = await prisma.warehouse.upsert({
    where: { code: 'WH-MAIN' }, update: {}, create: { code: 'WH-MAIN', name: '隔離驗收主倉' },
  });
  await prisma.product.create({ data: {
    id: sourceSku, productId: sourceSku, sku: sourceSku, name: '隔離驗收單品',
    category: 'freeze_dried', unit: 'g', price: 99,
    inventoryBalances: { create: { warehouseId: warehouse.id, unit: 'g', quantity: 100 } },
  } });
  await prisma.product.create({ data: {
    productId: jarSku, sku: jarSku, name: '隔離驗收新罐商品',
    category: 'freeze_dried', unit: '罐', price: 99, productCategory: 'JAR_EXCHANGE',
    priceTiers: { create: { unit: '罐', unitQty: 1, price: 99, bundleComponents: {
      create: { componentProductId: sourceSku, gramsPerPack: 20 },
    } } },
  } });
  const newSerial = generateJarCode();
  await prisma.jarCode.create({
    data: { id: newJarId, code: newSerial, status: 'unused', productSku: jarSku, pointValue: 1 },
  });
  if (prelinkSerialFixture) {
    // Model a known link on the already-delivered order without choosing the POS binding workflow.
    await prisma.refillOrder.update({
      where: { id: orderId },
      data: { newContainerSerial: newSerial },
    });
    await prisma.customer.create({
      data: { id: anotherMemberId, customerId: anotherMemberId, storeId, name: '同店對照測試會員' },
    });
  }
  if (previousPosAward) {
    // Model an existing award ledger entry whose historical timestamp is missing.
    await prisma.refillOrder.update({ where: { id: orderId }, data: { pointsAwardedAt: null } });
  }

  const tasks: Promise<unknown>[] = [];
  const requestContext = Symbol.for('@vercel/request-context');
  const runtime = globalThis as typeof globalThis & Record<symbol, unknown>;
  const previousContext = runtime[requestContext];
  runtime[requestContext] = { get: () => ({ waitUntil: (task: Promise<unknown>) => tasks.push(task) }) };
  let registration: { code: string; pointsEarned: number; balanceAfter: number } | undefined;
  try {
    if (prelinkSerialFixture) {
      const rejected = { ok: false, error: '序號無法登錄，請核對後再試或聯絡門市。', status: 409 };
      if (scenario === 'keep') {
        const conflicting = await prisma.refillOrder.create({
          data: {
            customerId, merchantId, status: 'completed', paidAt: new Date(),
            orderType, baseAmount: amount, totalAmount: amount, newContainerSerial: newSerial,
          },
        });
        try {
          assert.deepEqual(await redeemJarCode(customerId, newSerial), rejected);
        } finally {
          await prisma.refillOrder.delete({ where: { id: conflicting.id } });
        }
      }
      const otherReply = await redeemJarCode(anotherMemberId, newSerial);
      const unclaimed = await prisma.jarCode.findUniqueOrThrow({
        where: { id: newJarId },
        select: { status: true, redeemedByCustomerId: true },
      });
      assert.deepEqual(otherReply, rejected);
      assert.deepEqual(unclaimed, { status: 'unused', redeemedByCustomerId: null });
      assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: anotherMemberId } }), 0);
      assert.equal(tasks.length, 0, 'Rejecting a known serial must not schedule a standalone sale');
    }
    const { POST: lineWebhook } = await import('@/app/api/line/webhook/route');
    function sendLineText(attempt: string, message: string) {
      const body = JSON.stringify({ events: [{
        type: 'message',
        webhookEventId: `${key}-${attempt}`,
        replyToken: `${key}-${attempt}`,
        source: { type: 'user', userId: lineUserId },
        message: { type: 'text', text: message, id: `${key}-${attempt}` },
      }] });
      return lineWebhook(new Request('https://return.invalid/api/line/webhook', {
        method: 'POST',
        headers: { 'x-line-signature': createHmac('sha256', lineSecret).update(body).digest('base64') },
        body,
      }));
    }
    function sendTypedSerial(attempt: 'original' | 'repeat' | 'before-binding') {
      return sendLineText(attempt, newSerial);
    }
    await withSimulatedExternalEffects(async () => {
      if (!prelinkSerialFixture) {
        if (scenario === 'first') {
          const customerModel = prisma.customer;
          const findFirst = customerModel.findFirst;
          let lookupAttempts = 0;
          customerModel.findFirst = () => {
            lookupAttempts++;
            throw new Error('Temporary lookup failure in the isolated test');
          };
          try {
            for (const [index, [message, retry]] of [
              ['開始換罐', '開始換罐'],
              ['我的會員', '我的會員'],
              ['罐庫', '我的會員'],
              ['查點數', '我的會員'],
            ].entries()) {
              assert.equal((await sendLineText(`lookup-failed-${index}`, message)).status, 200);
              for (const task of tasks) await task;
              assert.deepEqual(lineReplies.shift()?.messages, [{
                type: 'text', text: `暫時無法查詢會員資料。請稍後再傳「${retry}」。`,
              }]);
            }
            assert.equal(lookupAttempts, 4);
          } finally {
            customerModel.findFirst = findFirst;
          }
        }
        await sendTypedSerial('before-binding');
        for (const task of tasks) await task;
        assert.equal(lineReplies.shift()?.messages[0]?.text, '請從 LINE 的換罐完成通知開啟原單，再點「登錄新罐」。');
        assert.equal(await prisma.order.count({ where: { customerId } }), 0);
        assert.equal(await prisma.jarCode.count({ where: { id: newJarId, status: 'unused' } }), 1);
        if (scenario === 'keep') {
          assert.deepEqual(await redeemJarCode(otherCustomerId, newSerial, orderId), {
            ok: false, error: '找不到可登錄新罐的訂單', status: 404,
          });
        }
        const { POST: registerJar } = await import('@/app/api/refill/orders/[id]/register-jar/route');
        const { createRequestStoreForAPI } = await import('next/dist/server/async-storage/request-store');
        const { createWorkStore } = await import('next/dist/server/async-storage/work-store');
        const { workAsyncStorage } = await import('next/dist/server/app-render/work-async-storage.external');
        const { workUnitAsyncStorage } = await import('next/dist/server/app-render/work-unit-async-storage.external');
        const { getImplicitTags } = await import('next/dist/server/lib/implicit-tags');
        const page = '/api/refill/orders/[id]/register-jar/route';
        const pathname = `/api/refill/orders/${orderId}/register-jar`;
        const implicitTags = await getImplicitTags(page, { pathname }, null);
        function registerFromLiff(token: string) {
          const request = new NextRequest(`https://return.invalid${pathname}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ idToken: token, code: newSerial }),
          });
          // Provide the request context used by next/headers in the real route.
          const requestStore = createRequestStoreForAPI(request, { pathname }, implicitTags, undefined, undefined);
          const workStore = createWorkStore({
            page,
            buildId: 'refill-acceptance',
            previouslyRevalidatedTags: [],
            renderOpts: {
              supportsDynamicResponse: true,
              experimental: { cacheComponents: false, authInterrupts: false },
              waitUntil: (task) => { tasks.push(task); },
              onClose: () => {},
              onAfterTaskError: undefined,
            },
          });
          return workAsyncStorage.run(workStore, () =>
            workUnitAsyncStorage.run(requestStore, () =>
              registerJar(request, { params: Promise.resolve({ id: orderId }) })));
        }
        assert.equal((await registerFromLiff('')).status, 401);
        assert.equal((await registerFromLiff('invalid-test-token')).status, 401);
        assert.equal(await prisma.jarCode.count({ where: { id: newJarId, status: 'unused' } }), 1);
        const attempts = await Promise.all([registerFromLiff(idToken), registerFromLiff(idToken)]);
        const [accepted, duplicate] = attempts.sort((left, right) => left.status - right.status);
        assert.equal(accepted.status, 200);
        assert.equal(duplicate.status, 409);
        registration = await accepted.json();
        assert.equal(registration?.code, newSerial);
      }
      const receipts = await Promise.all([
        sendTypedSerial('original'), sendTypedSerial('repeat'), sendTypedSerial('original'),
      ]);
      for (const task of tasks) await task;
      for (const receipt of receipts) {
        assert.equal(receipt.status, 200);
        assert.deepEqual(await receipt.json(), { ok: true });
      }
    });
  } finally {
    if (previousContext === undefined) delete runtime[requestContext];
    else runtime[requestContext] = previousContext;
    await Promise.all(tasks);
  }
  async function readSettlement() {
    const [original, ledger, sales, storeMoves, remainingStock, hqStock, paymentOrders, settlementAudits, jobs] = await Promise.all([
      prisma.refillOrder.findUniqueOrThrow({ where: { id: orderId } }),
      prisma.memberPointsLedger.findMany({
        where: { customerId },
        orderBy: { id: 'asc' },
        select: { sourceType: true, sourceRefId: true, pointsChange: true, balanceAfter: true, note: true },
      }),
      prisma.order.findMany({
        where: { customerId },
        orderBy: { id: 'asc' },
        select: { source: true, paymentStatus: true, total: true },
      }),
      prisma.refillStockTxn.count({ where: { storeId, flavourId } }),
      prisma.merchantRefillStock.findUniqueOrThrow({ where: { storeId_flavourId: { storeId, flavourId } } }),
      prisma.inventoryBalance.findUniqueOrThrow({
        where: { productId_warehouseId: { productId: sourceSku, warehouseId: warehouse.id } },
      }),
      prisma.paymentOrder.findMany({
        where: { refillOrderId: orderId },
        orderBy: { id: 'asc' },
      }),
      prisma.refillAuditLog.count({
        where: { refillOrderId: orderId, action: { in: ['ecpay_payment_paid', 'refill_delivered'] } },
      }),
      prisma.automationJob.count({ where: { entityType: 'refill_order', entityId: orderId } }),
    ]);
    return { original, ledger, sales, storeMoves, remainingStock, hqStock, paymentOrders, settlementAudits, jobs };
  }

  const beforeReplays = await readSettlement();
  const paidPayments = beforeReplays.paymentOrders.filter(payment => payment.status === 'paid' && payment.provider === 'ecpay');
  const [pickupReplay, ...paymentReplays] = await withSimulatedExternalEffects(() => Promise.all([
    completeRefillDelivery(delivery),
    ...paidPayments.flatMap(payment => [
      sendCallback(payment.amount, payment.merchantTradeNo),
      sendCallback(payment.amount, payment.merchantTradeNo, '0'),
    ]),
  ] as const));
  const afterReplays = await readSettlement();
  const { original, ledger, sales, storeMoves, remainingStock, hqStock } = afterReplays;
  const expectedPoints = 1;
  const actualPoints = ledger.reduce((total, row) => total + row.pointsChange, 0);
  const expectedAward = 0;
  const successfulRegistrations = lineReplies.filter(reply =>
    reply.messages.some(message => message.type === 'flex' && message.altText?.startsWith('存罐成功')));
  const registrationPointsMatch = prelinkSerialFixture
    ? successfulRegistrations[0]?.messages.some(message => message.altText === `存罐成功 +${expectedAward}`) === true
      && successfulRegistrations[0]?.messages.some(message => message.text?.includes(`罐庫點數：${expectedPoints}`)) === true
    : registration?.pointsEarned === expectedAward && registration.balanceAfter === expectedPoints;
  const registrationCount = successfulRegistrations.length + Number(Boolean(registration));
  const results = {
    originalOrderLinked: original.newContainerSerial === newSerial,
    points: actualPoints === expectedPoints
      && registrationPointsMatch
      && ledger.some(row => row.balanceAfter === expectedPoints),
    oneSerialRegistration: registrationCount === 1
      && lineReplies.some(reply => reply.messages.some(message => message.text === '序號已使用')),
    oneReplyPerWebhookEvent: lineReplies.length === 2
      && lineReplies.some(reply => reply.replyToken === `${key}-original`)
      && lineReplies.some(reply => reply.replyToken === `${key}-repeat`),
    noDuplicatePoints: ledger.length === 2
      && ledger.filter(row => row.pointsChange !== 0).length <= 1,
    ledgerMatchesOriginal: expectedPoints > 0
      ? ledger.some(row => row.sourceType === 'refill_completed' && row.sourceRefId === orderId && row.pointsChange === 1)
      : ledger[0]?.sourceRefId === newJarId && ledger[0]?.note?.includes(orderId) === true,
    orderAwardMatches: Boolean(original.pointsAwardedAt) === (expectedPoints > 0 && !previousPosAward),
    noAdditionalSale: sales.length === 0,
    shopStockDeductedOnce: storeMoves === 1 && remainingStock.quantity === 0,
    hqStockUnchanged: hqStock.quantity === 100,
    latePaymentCallbacksAcknowledged: paymentReplays.length === (topup && !storeTopup ? 4 : 2)
      && paymentReplays.every(response => response === '1|OK'),
    latePosDeliveryWasReplay: pickupReplay.repeated === true,
    settledStateUnchanged: isDeepStrictEqual(afterReplays, beforeReplays),
    oneCompletionNotification: linePushes.length === 1,
  };
  t.diagnostic(JSON.stringify({
    scenario, prelinkSerialFixture, previousPosAward, newSerial, orderId, expectedPoints, actualPoints,
    sameStoreOtherMemberRejected: prelinkSerialFixture ? true : null,
    conflictingOriginalsRejected: prelinkSerialFixture && scenario === 'keep' ? true : null,
    successfulRegistrations: registrationCount, sales, hqGrams: hqStock.quantity, results,
  }));
  assert.deepEqual(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name), [],
    'Original order, points, revenue and inventory must agree after LINE registration');
}

test('NT$129 first jar: booked without an appointment, paid by signed test callback and delivered once',
  options, (t) => verifyPreorder(t, 'first'));
test('NT$99 exchange: a reserved LINE jar and confirmed physical return permit one POS delivery',
  options, (t) => verifyPreorder(t, 'exchange'));
test('NT$30 top-up: the original order remains blocked until one additional payment is recorded',
  options, (t) => verifyPreorder(t, 'topup'));
test('NT$30 store top-up: reserves the original order, records cash once and posts store settlement',
  options, (t) => verifyPreorder(t, 'store_topup'));
test('later pickup: keep the paid NT$99 order and reserved stock until the customer returns with the empty jar',
  options, (t) => verifyPreorder(t, 'keep'));
test('an existing POS point on the linked original order is not awarded again by LINE',
  { skip: !prelinkSerialFixture }, (t) => verifyPreorder(t, 'exchange', true));

test('a verified empty jar is awaiting handover and needs no additional return reminder', () => {
  assert.deepEqual(getRefillPickupCopy({
    status: 'old_container_verified', orderType: 'exchange', deliveryMode: 'exchange', extraAmount: 0,
  }), {
    title: '付款完成啦',
    statusLabel: '空罐已驗收，等待交付',
    message: '空罐已驗收。請出示這筆訂單，由店員確認交付。',
  });
});

test('an order link offers retry after confirmed failure and waits for unresolved top-ups', () => {
  assert.equal(getRefillOrderStep('payment_failed', true), 'confirm_preorder');
  assert.equal(getRefillOrderStep('payment_failed', false), 'confirm_preorder');
  assert.equal(getRefillOrderStep('awaiting_extra_payment', false), 'topup');
  assert.equal(getRefillOrderStep('awaiting_extra_payment', true), 'confirming');
});

test('a cancelled or expired order stops payment polling even with a paid return hint', () => {
  assert.equal(getRefillOrderStep('cancelled', true), 'closed');
  assert.equal(getRefillOrderStep('expired', true), 'closed');
  assert.equal(getRefillOrderStep('cancelled', false), 'closed');
  assert.equal(getRefillOrderStep('expired', false), 'closed');
});
