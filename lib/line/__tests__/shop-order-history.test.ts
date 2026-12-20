import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { lineShopOrderHistoryMessages } from '../shop-order-history';
import { claimShopShipmentNotice, sendClaimedShopShipmentNotice, shopShipmentNoticeLabel } from '../shop-shipment-notification';

const row = {
  orderNumber: 'LINE-123', total: 345, status: 'confirmed', fulfillmentStatus: 'pending', paymentStatus: 'paid',
  orderedAt: new Date('2026-07-12T23:11:00Z'), note: '收件人：私人資料\n手機：0900000000',
  shipments: [{ carrier: '宅配', trackingNumber: 'A056', status: 'shipped' }],
};
type Db = NonNullable<Parameters<typeof lineShopOrderHistoryMessages>[2]>;
function history(rows: typeof row[]) {
  const calls: unknown[] = [];
  const db = { order: { findMany: async (args: { where: unknown; skip: number; take: number }) => {
    calls.push(args.where);
    return rows.slice(args.skip, args.skip + args.take);
  } } } as unknown as Db;
  return {
    calls,
    send: async (query = '') => JSON.stringify(await lineShopOrderHistoryMessages('Utest', new URLSearchParams(query), db)),
  };
}

test('查單限定原 LINE 帳號、不依目前會員身分或付款連結效期，翻頁與客服不啟動結帳', async () => {
  const { calls, send } = history([row, row, row, { ...row, orderNumber: 'LINE-999' }]);
  const page = await send();
  assert.deepEqual(calls[0], {
    source: 'line', externalStore: 'line-chat', deletedAt: null, archivedAt: null, lineShopPayment: { lineUserId: 'Utest' },
  });
  assert.match(page, /LINE-123.*NT\$345.*已寄出.*宅配.*A056.*jd=fm_line_orders&page=2/);
  assert.doesNotMatch(page, /LINE-999|私人資料|0900000000/);
  assert.match(await send('page=2'), /LINE-999.*上一頁/);
  assert.match(await send('number=LINE-123'), /全部 LINE 訂單/);
  assert.deepEqual(calls[2], { ...(calls[0] as object), orderNumber: 'LINE-123' });
  assert.match(await send('help=1'), /訂單編號.*取消、退款或配送.*客服/);
  for (const bad of ['number=LINE-1&number=LINE-2', 'number=WEB-3', 'page=0']) {
    assert.match(await send(bad), /聯繫客服/);
  }
  assert.equal(calls.length, 3);
  assert.match(await history([]).send(), /較早的訂單.*客服/);
});

test('退款和取消優先於舊配送狀態、核帳資訊不外洩，售後不帶回付款', async () => {
  for (const [changes, text] of [
    [{ paymentStatus: 'refunded', status: 'cancelled' }, /已退款/],
    [{ status: 'cancelled', fulfillmentStatus: 'returned' }, /已取消.*退款進度/],
    [{ fulfillmentStatus: 'returned' }, /已退回/],
    [{ status: 'completed' }, /已完成/],
    [{ shipments: [], status: 'packed' }, /已備貨/],
    [{ shipments: [] }, /等待出貨/],
    [{ shipments: [], paymentStatus: 'unpaid', note: row.note + '\n轉帳末五碼：65511' }, /等待核帳/],
  ] as [Partial<typeof row>, RegExp][]) {
    const message = await history([{ ...row, ...changes }]).send();
    assert.match(message, text);
    assert.match(message, /jd=fm_line_orders&help=1/);
    assert.doesNotMatch(message, /A056|65511|私人資料|查看付款資訊|shop_checkout|shop_pay/);
  }
});

const enabled = process.env.RF_ISOLATED_HANDOFF_TEST === '1' && process.env.CI === 'true'
  && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test'
  && process.env.EXTERNAL_EFFECTS_MODE === 'disabled';
test('隔離資料庫：訪客與改綁會員只看原單，同筆並行出貨僅通知一次', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const guest = 'U' + randomUUID();
  const member = 'U' + randomUUID();
  const customer = await prisma.customer.create({ data: {
    customerId: randomUUID(), name: 'CI 重綁', lineUserId: guest,
  } });
  const create = (owner: string | null, customerId: string | null) => prisma.order.create({
    data: {
      customerId, orderNumber: 'LINE-' + BigInt('0x' + randomUUID().replaceAll('-', '').slice(0, 20)),
      source: 'line', externalStore: 'line-chat', externalOrderId: randomUUID(), subtotal: 230, total: 230,
      paymentStatus: 'paid', status: 'shipped', paidAt: new Date(),
      lineShopPayment: owner ? { create: {
        lineUserId: owner, amount: 230, merchantTradeNo: randomUUID(), status: 'transfer', expiresAt: new Date(0),
      } } : undefined,
      shipments: { create: { shipmentNumber: randomUUID(), type: 'customer_order', status: 'shipped' } },
    }, include: { shipments: true },
  });
  const a = await create(guest, null);
  const b = await create(member, customer.id);
  const legacy = await create(null, customer.id);
  const orders = async (id: string, query = '') => JSON.stringify(await lineShopOrderHistoryMessages(id, new URLSearchParams(query)));
  const guestView = await orders(guest);
  const memberView = await orders(member);
  assert.ok(guestView.includes(a.orderNumber) && !guestView.includes(b.orderNumber) && !guestView.includes(legacy.orderNumber));
  assert.ok(memberView.includes(b.orderNumber) && !memberView.includes(a.orderNumber));
  assert.match(await orders(guest, 'number=' + b.orderNumber), /聯繫客服協助/);

  const shipmentId = b.shipments[0].id;
  const claim = () => prisma.$transaction(tx => claimShopShipmentNotice(tx, b.id, shipmentId));
  await assert.rejects(prisma.$transaction(async tx => {
    assert.ok(await claimShopShipmentNotice(tx, b.id, shipmentId));
    throw new Error('test rollback');
  }), /test rollback/);
  const sent: string[] = [];
  await Promise.all([1, 2].map(async () => {
    if (await claim()) await sendClaimedShopShipmentNotice(prisma, b.id, shipmentId, async input => {
      sent.push(input.lineUserId!);
      return { status: 'sent' };
    });
  }));
  assert.deepEqual(sent, [member]);
  assert.equal(await claim(), false);
  assert.match(await shopShipmentNoticeLabel(prisma, b.id), /已接受/);
});
