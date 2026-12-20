import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('chat keeps the prior manual order separate while adding, reporting, retrying and reopening', async t => {
  const load = createRequire(import.meta.url);
  function substitute(name: string, value: unknown) {
    const path = load.resolve(name);
    const previous = load.cache[path];
    const fake = new Module(path);
    fake.exports = value;
    fake.loaded = true;
    load.cache[path] = fake;
    t.after(() => { if (previous) load.cache[path] = previous; else delete load.cache[path]; });
  }
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected network call'); });
  const user = 'synthetic-line-user';
  const order = {
    id: 'old-order', orderNumber: 'LINE-123', source: 'line', externalStore: 'line-chat',
    status: 'draft', paymentStatus: 'unpaid', paidAt: null, archivedAt: null, deletedAt: null,
    customerId: null, customer: null, note: '原資料', total: 364, externalOrderId: 'old-key',
    lineShopPayment: { lineUserId: user, status: 'transfer', amount: 364 },
  };
  const draft = { orderId: order.id, orderNumber: order.orderNumber, checkoutKey: order.externalOrderId,
    items: [{ productId: '1', variantId: '1', title: '舊商品', price: 304, quantity: 1 }] };
  let session = { flow: 'shop', step: 'ASK_LAST5', payload: JSON.stringify(draft), updatedAt: new Date() };
  let writes = 0;
  let reply = '';
  substitute('@/lib/prisma', { prisma: {
    productPriceTier: { findMany: async () => [{ shopifyVariantId: '2' }] },
    lineChatSession: {
      findUnique: async () => session,
      upsert: async ({ update }: { update: typeof session }) => { session = { ...update, updatedAt: new Date() }; },
    },
    order: {
      findUnique: async ({ where }: { where: { orderNumber: string } }) =>
        where.orderNumber === order.orderNumber ? { ...order } : null,
      updateMany: async ({ data }: { data: { note: string } }) => {
        writes++;
        order.note = data.note;
        return { count: 1 };
      },
    },
  } });
  substitute('@/lib/line/shop-catalog', { findLineShopProduct: async () => ({
    id: 'new', title: '新商品', price: 999, variantId: '2', variantTitle: '大包',
  }) });
  substitute('@/lib/line/shop-card-payment-service', { acceptsLineShopCardPayments: () => false });
  substitute('@/lib/campaigns/jiba-two-piece/transfer-env', { requireJibaTransferAccount: () =>
    ({ bankName: '模擬銀行', bankCode: '000', account: 'synthetic' }) });
  substitute('@/lib/line/reply', { replyLineMessage: async (_: string, messages: unknown) => {
    reply = JSON.stringify(messages);
  } });
  const shop = load('@/lib/line/shop-checkout') as typeof import('../shop-checkout');
  const send = async (text: string, uid = user) => {
    reply = '';
    // Three order digits plus five transfer digits can also resemble a jar code.
    const acceptsFields = text.replace(/\D/g, '').length !== 8;
    assert.equal(await shop.handleLineShopMessage('local', uid, text, acceptsFields), true);
    return reply;
  };
  const added = await shop.addLineShopItem(user, '2');
  assert.ok(added.ok);
  const cart = JSON.stringify(await shop.getLineShopCartMessages(user));
  assert.match(cart, /新商品/);
  assert.match(cart, /查看上筆訂單.*jd=fm_line_orders&number=LINE-123/);
  assert.doesNotMatch(cart, /查看付款資訊 LINE-123/);
  assert.doesNotMatch(cart, /舊商品/);
  const saved = session.payload;
  const lookup = '查看付款資訊 LINE-123';
  assert.match(await send(lookup), /NT\$364/);
  assert.doesNotMatch(await send(lookup, 'other-user'), /模擬銀行/);
  assert.match(await send('LINE-123 末五碼 00234'), /待人工核帳/);
  assert.match(await send('LINE-123 末五碼 00234'), /已收到末五碼/);
  assert.equal(writes, 1);
  assert.match(order.note, /原資料\n轉帳末五碼：00234/);
  assert.equal(session.payload, saved);
  order.paymentStatus = 'paid';
  assert.match(await send(lookup), /已付款/);
  order.status = 'cancelled';
  assert.doesNotMatch(await send(lookup), /模擬銀行/);
  assert.doesNotMatch(await send('LINE-123 末五碼 00456'), /待人工核帳/);
  assert.equal(writes, 1);
});
