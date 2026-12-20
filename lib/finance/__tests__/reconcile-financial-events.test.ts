import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileFinancialEvents, type FinancialEventFact } from '@/lib/finance/reconcile-financial-events';

const parts = [
  { paymentOrderId: 'base', purpose: 'refill', amountTwd: 99, month: '2032-01' },
  { paymentOrderId: 'top', purpose: 'extra_topup', amountTwd: 30, month: '2032-02' },
];
const sources = [
  { sourceKind: 'line_shop', sourceId: 'order-1', amountTwd: 520, merchantId: null },
  { sourceKind: 'refill', sourceId: 'refill-1', amountTwd: 129, merchantId: 'merchant-1', refillPayments: parts },
  { sourceKind: 'refill', sourceId: 'refill-2', amountTwd: 99, merchantId: 'merchant-1' },
] as const;

test('read-only reconciliation separates matches, missing, mismatches and unexpected events', () => {
  const report = reconcileFinancialEvents({
    sources,
    events: [
      {
        sourceKind: 'line_shop', sourceId: 'order-1', eventType: 'payment_confirmed',
        amountTwd: 520, merchantId: null, idempotencyKey: 'line-shop:order-1:paid',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        ...parts[0], merchantId: 'merchant-1', idempotencyKey: 'refill:refill-1:paid-1',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        ...parts[1], merchantId: 'merchant-1', idempotencyKey: 'refill:refill-1:paid-2',
      },
      {
        sourceKind: 'line_shop', sourceId: 'order-orphan', eventType: 'payment_confirmed',
        amountTwd: 300, merchantId: null, idempotencyKey: 'line-shop:orphan:paid',
      },
    ],
  });

  assert.deepEqual(report.summary, {
    sourceCount: 3,
    eventCount: 4,
    matchedCount: 2,
    missingCount: 1,
    mismatchCount: 0,
    unexpectedCount: 1,
  });
  assert.deepEqual(report.matched.map((row) => row.sourceId), ['order-1', 'refill-1']);
  assert.deepEqual(report.missing.map((row) => row.sourceId), ['refill-2']);
  assert.equal(report.matched[1]?.actualAmountTwd, 129);
  assert.equal(report.matched[1]?.eventCount, 2);
  assert.deepEqual(report.unexpected.map((row) => row.sourceId), ['order-orphan']);
});

test('repeated idempotency keys are reported as duplicate events', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[1]],
    events: [
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 100, merchantId: 'merchant-1', idempotencyKey: 'refill:payment-1:paid',
      },
      {
        sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
        amountTwd: 29, merchantId: 'merchant-1', idempotencyKey: 'refill:payment-1:paid',
      },
    ],
  });

  assert.equal(report.mismatched[0]?.reason, 'duplicate_events');
  assert.equal(report.mismatched[0]?.actualAmountTwd, 129);
});

test('merchant mismatch is reported even when the amount matches', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[1]],
    events: [{
      sourceKind: 'refill', sourceId: 'refill-1', eventType: 'payment_confirmed',
      amountTwd: 129, merchantId: 'merchant-other', idempotencyKey: 'refill:refill-1:paid',
    }],
  });

  assert.equal(report.mismatched[0]?.reason, 'merchant_mismatch');
  assert.equal(report.summary.matchedCount, 0);
});

test('non-payment events do not satisfy a paid source', () => {
  const report = reconcileFinancialEvents({
    sources: [sources[0]],
    events: [{
      sourceKind: 'line_shop', sourceId: 'order-1', eventType: 'shipping_charged',
      amountTwd: 60, merchantId: null, idempotencyKey: 'line-shop:order-1:shipping',
    }],
  });

  assert.equal(report.summary.missingCount, 1);
  assert.equal(report.summary.eventCount, 0);
});

test('fractional legacy totals can never be rounded into a false match', () => {
  const report = reconcileFinancialEvents({
    sources: [{ sourceKind: 'line_shop', sourceId: 'order-fractional', amountTwd: 100.5, merchantId: null }],
    events: [{
      sourceKind: 'line_shop', sourceId: 'order-fractional', eventType: 'payment_confirmed',
      amountTwd: 101, merchantId: null, idempotencyKey: 'line-shop:order-fractional:paid',
    }],
  });

  assert.equal(report.mismatched[0]?.reason, 'invalid_source_amount');
  assert.equal(report.summary.matchedCount, 0);
});

test('同一預購 99 加 30 必須對到原收款、用途與台北月份，總額相同仍可能錯帳', () => {
  const check = (entries: typeof parts) => reconcileFinancialEvents({
    sources: [sources[1]],
    events: entries.map((p, index) => ({ ...sources[1], ...p, eventType: 'payment_confirmed', idempotencyKey: String(index) })),
  });
  const [base, top] = parts;
  assert.equal(check([top, base]).summary.matchedCount, 1);
  for (const pieces of [
    [{ ...base, amountTwd: 100 }, { ...top, amountTwd: 29 }],
    [base, { ...top, purpose: 'refill' }],
    [base, { ...top, paymentOrderId: '' }],
    [base, { ...top, paymentOrderId: 'base' }],
    [base, { ...top, month: '2032-01' }],
    [{ ...base, amountTwd: 129 }],
  ]) {
    assert.equal(check(pieces).mismatched[0]?.reason, 'payment_detail_mismatch');
  }
  assert.equal(check([base]).mismatched[0]?.reason, 'amount_mismatch');
});

test('唯讀查核按台北月界分開主款與補款，報表不寫入資料', {
  skip: process.env.RF_ISOLATED_PAYMENT_TEST === '1' && process.env.CI === 'true' &&
    process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
    process.env.EXTERNAL_EFFECTS_MODE === 'disabled' ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.username === 'ci' &&
    url.pathname === '/ci' && !url.search && !url.hash);
  const { randomUUID } = await import('node:crypto');
  const { execFileSync } = await import('node:child_process');
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const merchant = await prisma.merchant.create({ data: { name: '合成門市', merchantId: randomUUID() } });
  const buyer = await prisma.customer.create({ data: { customerId: randomUUID(), name: '合成會員' } });
  const order = await prisma.refillOrder.create({ data: {
    customerId: buyer.id, merchantId: merchant.id, orderType: 'exchange', deliveryMode: 'first',
    status: 'paid_waiting_return', baseAmount: 99, extraAmount: 30, totalAmount: 129,
  } });
  for (const [amount, purpose, date] of [
    [99, 'refill', '2032-01-31T15:59:59Z'], [30, 'extra_topup', '2032-01-31T16:00:00Z'],
  ] as const) {
    const paidAt = new Date(date);
    const payment = await prisma.paymentOrder.create({ data: {
      refillOrderId: order.id, merchantTradeNo: randomUUID(), status: 'paid', purpose, amount, paidAt,
    } });
    await prisma.financialEvent.create({ data: {
      merchantId: merchant.id, refillOrderId: order.id, idempotencyKey: randomUUID(), actorType: 'ecpay',
      sourceKind: 'refill', eventType: 'payment_confirmed', occurredAt: paidAt, amountTwd: amount,
      metadata: { paymentOrderId: payment.id, purpose },
    } });
  }
  function report(cutover: string) {
    const result = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/reconcile-financial-events.ts'], {
      env: { ...process.env, FINANCIAL_LEDGER_CUTOVER_AT: cutover }, encoding: 'utf8',
    });
    const data = JSON.parse(result);
    assert.ok(data.readOnly);
    return data.matched.find((r: { sourceId: string }) => r.sourceId === order.id);
  }
  const both = report('2032-01-01T00:00:00+08:00');
  assert.equal(both.actualAmountTwd, 129);
  assert.deepEqual(both.refillPayments.map((p: { month: string }) => p.month), ['2032-01', '2032-02']);
  const onlyTopup = report('2032-02-01T00:00:00+08:00');
  assert.equal(onlyTopup.actualAmountTwd, 30);
  assert.equal(onlyTopup.refillPayments[0].purpose, 'extra_topup');
  assert.equal(await prisma.financialEvent.count({ where: { refillOrderId: order.id } }), 2);
});

test('LINE 跨月退貨逐筆驗原款，不能以沖抵後為零取代核對', () => {
  const details = { refunded: true, paidMonth: '2034-01', inPeriod: true, merchandiseTwd: 304, shippingTwd: 60 };
  const sale = { ...sources[0], amountTwd: 364, shop: details };
  const saleEvent = {
    ...sources[0], amountTwd: 364, eventType: 'payment_confirmed', eventId: 'original',
    idempotencyKey: 'sale', month: '2034-01', occurredAt: new Date('2034-01-31T15:59:59Z'),
  };
  const reversal = {
    ...saleEvent, eventType: 'reversal', eventId: 'refund', idempotencyKey: 'refund',
    reversesEventId: 'original', amountTwd: -364, month: '2034-02', occurredAt: new Date('2034-01-31T16:00:00Z'),
  };
  const check = (entries: FinancialEventFact[], shop = details) =>
    reconcileFinancialEvents({ sources: [{ ...sale, shop }], events: entries });
  assert.equal(check([reversal, saleEvent]).matched[0].actualAmountTwd, 0);
  for (const events of [
    [saleEvent], [reversal], [saleEvent, { ...reversal, reversesEventId: 'other' }],
    [saleEvent, { ...reversal, amountTwd: -304 }],
    [saleEvent, { ...reversal, merchantId: 'other' }],
    [saleEvent, { ...reversal, occurredAt: new Date('2034-01-30T00:00:00Z') }],
    [saleEvent, { ...reversal, month: '2033-12' }],
    [saleEvent, { ...saleEvent, idempotencyKey: 'again' }, reversal],
    [saleEvent, reversal, { ...reversal, idempotencyKey: 'again' }],
    [{ ...saleEvent, amountTwd: 424 }, { ...reversal, amountTwd: -424 }],
    [{ ...saleEvent, month: '2033-12' }, reversal],
  ]) assert.equal(check(events).summary.matchedCount, 0);
  assert.equal(check([saleEvent, reversal], { ...details, refunded: false }).summary.matchedCount, 0);
  assert.equal(check([saleEvent, reversal], { ...details, shippingTwd: 120 }).summary.matchedCount, 0);
  assert.equal(check([saleEvent, reversal], { ...details, shippingTwd: 60.5, merchandiseTwd: 303.5 }).summary.matchedCount, 0);
  assert.equal(check([saleEvent], { ...details, refunded: false }).summary.matchedCount, 1);
  assert.equal(reconcileFinancialEvents({ sources: [], events: [reversal] }).summary.unexpectedCount, 1);
});

test('月底 LINE 購物跨月全額沖銷，次月只列負數，原運費不重算', {
  skip: process.env.RF_ISOLATED_PAYMENT_TEST === '1' && process.env.CI === 'true' &&
    process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
    process.env.EXTERNAL_EFFECTS_MODE === 'disabled' ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' && url.username === 'ci' &&
    url.pathname === '/ci' && !url.search && !url.hash);
  const { randomUUID } = await import('node:crypto');
  const { execFileSync } = await import('node:child_process');
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const paidAt = new Date('2034-01-31T15:59:59Z');
  const order = await prisma.order.create({ data: {
    orderNumber: randomUUID(), source: 'line', externalStore: 'line-chat', paymentStatus: 'refunded', paidAt,
    subtotal: 310, discount: 6, shippingFee: 60, total: 364,
  } });
  const fact = { orderId: order.id, actorType: 'hq', sourceKind: 'line_shop', metadata: {} };
  const original = await prisma.financialEvent.create({ data: {
    ...fact, idempotencyKey: randomUUID(), amountTwd: 364, eventType: 'payment_confirmed', occurredAt: paidAt,
  } });
  function report(month: string) {
    const raw = execFileSync(process.execPath, ['--import', 'tsx', 'scripts/reconcile-financial-events.ts'], {
      env: { ...process.env, FINANCIAL_LEDGER_CUTOVER_AT: month + '-01T00:00:00+08:00' }, encoding: 'utf8',
    });
    const data = JSON.parse(raw);
    assert.ok(data.readOnly);
    return data;
  }
  assert.ok(report('2034-01').mismatched.some((r: { sourceId: string }) => r.sourceId === order.id));
  const refund = await prisma.financialEvent.create({ data: {
    ...fact, idempotencyKey: randomUUID(), amountTwd: -364, eventType: 'reversal', reversesEventId: original.id,
    occurredAt: new Date('2034-01-31T16:00:00Z'),
  } });
  const find = (month: string) => report(month).matched.find((r: { sourceId: string }) => r.sourceId === order.id);
  const both = find('2034-01');
  assert.equal(both.actualAmountTwd, 0);
  assert.equal(both.eventCount, 2);
  assert.deepEqual(both.shopMovements, [
    { eventId: original.id, month: '2034-01', amountTwd: 364, merchandiseTwd: 304, shippingTwd: 60 },
    { eventId: refund.id, month: '2034-02', amountTwd: -364, merchandiseTwd: -304, shippingTwd: -60 },
  ]);
  const feb = find('2034-02');
  assert.equal(feb.eventCount, 1);
  assert.equal(feb.actualAmountTwd, -364);
  assert.deepEqual(feb.shopMovements, both.shopMovements.slice(1));
  assert.equal(feb.originalEventId, original.id);
  assert.equal(find('2034-03'), undefined);
  assert.equal(await prisma.financialEvent.count({ where: { orderId: order.id } }), 2);
});
