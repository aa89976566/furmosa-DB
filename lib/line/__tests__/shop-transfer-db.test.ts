import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { reportShopTransfer, shopPaymentState } from '../shop-transfer';

const isolated = process.env.CI === 'true' && process.env.NODE_ENV === 'test'
  && process.env.APP_ENV !== 'production' && process.env.EXTERNAL_EFFECTS_MODE !== 'enabled'
  && process.env.DATABASE_URL;

test('manual transfer keeps the LINE owner, rejects stale writes and accepts only one concurrent report', {
  skip: isolated ? false : 'requires the isolated CI database',
}, async (t) => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');
  const { prisma } = await import('@/lib/prisma');
  const { registerLineShopPayment } = await import('../shop-card-payment-service');
  const uid = 'U' + randomUUID().replaceAll('-', '');
  const checkoutKey = randomUUID();
  const order = await prisma.order.create({
    data: { orderNumber: 'LINE-CI-' + randomUUID(), externalOrderId: checkoutKey, source: 'line',
      externalStore: 'line-chat', subtotal: 304, shippingFee: 60, total: 364, note: '原收件資料' },
  });
  const where = { id: order.id };
  t.after(async () => {
    try {
      await prisma.lineShopPayment.deleteMany({ where: { orderId: order.id } });
      await prisma.order.delete({ where });
    } finally {
      await prisma.$disconnect();
    }
  });
  await registerLineShopPayment(prisma, order, uid);
  const read = () => prisma.order.findUniqueOrThrow({ where,
    include: { lineShopPayment: true, customer: { select: { lineUserId: true } } } });
  const pending = await read();
  assert.equal(pending.lineShopPayment?.status, 'transfer');
  assert.equal(shopPaymentState(pending, uid), 'transfer');
  assert.equal(shopPaymentState(pending, uid + 'other'), 'unavailable');
  const report = () => reportShopTransfer(prisma, pending, uid, undefined, '00123');
  await prisma.order.update({ where, data: { status: 'cancelled' } });
  assert.equal(await report(), false);
  await prisma.order.update({ where, data: { status: 'draft', paymentStatus: 'paid' } });
  assert.equal(await report(), false);
  await prisma.order.update({ where, data: { paymentStatus: 'unpaid', archivedAt: new Date() } });
  assert.equal(await report(), false);
  await prisma.order.update({ where, data: { archivedAt: null } });
  assert.equal((await Promise.all([report(), report()])).filter(Boolean).length, 1);
  const after = await read();
  assert.equal(after.note, '原收件資料\n轉帳末五碼：00123\n顧客已回報，待人工核帳');
  assert.equal(shopPaymentState(after, uid), 'reported');
  assert.equal(after.paymentStatus, 'unpaid');
  assert.equal(after.total, 364);
});
