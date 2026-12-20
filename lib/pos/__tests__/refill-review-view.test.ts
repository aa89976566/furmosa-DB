import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { refillReviewDisplay } from '../refill-review-view';
import { classifyUnpaidRefill, toLedgerEntryView, summarizeStoreLedger } from '../store-ledger';

const enabled = process.env.RF_ISOLATED_HANDOFF_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('POS 以本店付款編號顯示遲到或重複付款，跨月重送不重複列示，不影響已認列金額', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  const merchant = async () => prisma.merchant.create({ data: { merchantId: randomUUID(), name: '合成商店' } });
  const a = await merchant(), b = await merchant();
  const customer = await prisma.customer.create({ data: { customerId: randomUUID(), name: '合成顧客' } });
  const customerId = customer.id;
  const merchantId = a.id;
  const prev = new Date('2026-10-25T01:00Z');
  const first = new Date('2026-11-02T10:00Z');
  const later = new Date('2026-12-01T01:00Z');
  const period = { merchantId, periodStart: new Date('2026-11-01T00:00Z'), periodEnd: new Date('2026-11-30T23:59Z') };
  t.after(async () => {
    await prisma.refillAuditLog.deleteMany({ where: { merchantId: { in: [a.id, b.id] } } });
    await prisma.refillOrder.deleteMany({ where: { customerId } });
    await prisma.customer.delete({ where: { id: customerId } });
    await prisma.merchant.deleteMany({ where: { id: { in: [a.id, b.id] } } });
  });
  const order = async (id: string) => prisma.refillOrder.create({ data: {
    merchantId: id, customerId, orderType: 'first', deliveryMode: 'first', status: 'cancelled',
    baseAmount: 129, totalAmount: 129, createdAt: prev,
  } });
  const closed = await order(a.id), other = await order(b.id), disputed = await order(a.id);
  const make = async (refillOrderId: string, status = 'failed') => prisma.paymentOrder.create({ data: {
    refillOrderId, status, purpose: 'refill', amount: 129, provider: 'ecpay', merchantTradeNo: randomUUID(),
    createdAt: prev, paidAt: status === 'duplicate_paid' || status === 'paid' ? first : null,
  } });
  const late = await make(closed.id);
  const duplicate = await make(disputed.id, 'duplicate_paid');
  const paid = await make(disputed.id, 'paid');
  const foreign = await make(other.id);
  const notify = async (payment: typeof late, date: Date, action: string, store = merchantId, id = payment.refillOrderId) =>
    prisma.refillAuditLog.create({ data: {
      paymentOrderId: payment.id, refillOrderId: id, merchantId: store, actorType: 'ecpay',
      success: false, action, createdAt: date, detail: { privateNote: 'must-not-appear' },
    } });
  const review = 'ecpay_closed_payment_requires_review';
  await notify(late, first, review);
  await notify(late, first, review);
  await notify(late, later, review);
  await notify(duplicate, first, 'ecpay_duplicate_payment_requires_refund');
  await notify(paid, first, 'ecpay_callback_duplicate');
  await notify(foreign, first, review, b.id);
  await notify(await make(closed.id), first, review, b.id);
  await notify(await make(closed.id), first, review, a.id, other.id);
  await notify(await make(closed.id), first, 'ecpay_callback_duplicate');
  const raw = [classifyUnpaidRefill({
    id: closed.id, createdAt: prev, amount: 129, paymentStatus: 'cancelled',
    storeId: a.id, jarSerial: null, customerName: customer.name, customerId, refillDisplay: '合成預購',
  })];
  const before = structuredClone(raw);
  const display = await refillReviewDisplay(prisma, period, raw);
  assert.deepEqual(raw, before);
  assert.deepEqual(display.map(e => e.sourceId).sort(), [late.id, duplicate.id].sort());
  assert.doesNotMatch(JSON.stringify(display), /must-not-appear/);
  assert.ok(display.every(e => toLedgerEntryView(e).statusLabel === '付款待核對'));
  const totals = summarizeStoreLedger(display);
  assert.equal(totals.storeOwesFurmosa, 0);
  assert.equal(totals.furmosaOwesStore, 0);
  assert.deepEqual(await refillReviewDisplay(prisma, { ...period, periodStart: later, periodEnd: later }, []), []);
  const second = await refillReviewDisplay(prisma, { ...period, merchantId: b.id }, []);
  assert.deepEqual(second.map(e => e.sourceId), [foreign.id]);
  assert.equal((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: late.id } })).status, 'failed');
});
