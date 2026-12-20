import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_SHOP_VARIANTS_TEST === '1' && process.env.CI === 'true'
  && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test'
  && process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('LINE cart variants map to two active item tiers and one exact transfer amount', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  assert.equal(process.env.DATABASE_URL, process.env.DIRECT_URL);

  const id = randomUUID();
  const uid = 'U' + id.replaceAll('-', '');
  const key = 'CI-variant-' + id;
  const variants = [50, 100].map(grams => ({
    id: '98' + Number.parseInt(id.slice(0, 8), 16) + grams, title: grams + 'g',
    price: grams === 50 ? 199 : 359, available: true,
  }));
  t.mock.method(globalThis, 'fetch', async (input: string) => {
    assert.match(input, /\/collections\/all\/products\.json/);
    return Response.json({ products: [{ id: 1, title: '凍乾', handle: 'freeze', variants }] });
  });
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
  let reply = '';
  const respond = async (_token: string, messages: unknown) => { reply = JSON.stringify(messages); };
  substitute('@/lib/line/reply', { replyLineMessage: respond, replyLineText: respond });
  substitute('@/lib/campaigns/jiba-two-piece/transfer-env', { requireJibaTransferAccount: () =>
    ({ bankName: '模擬銀行', bankCode: '000', account: 'synthetic' }) });
  const { prisma } = load('@/lib/prisma') as typeof import('@/lib/prisma');
  const shop = load('@/lib/line/shop-checkout') as typeof import('../shop-checkout');
  t.after(async () => {
    try {
      const owned = { source: 'line', externalStore: 'line-chat', lineShopPayment: { lineUserId: uid } };
      const orders = await prisma.order.findMany({ where: owned, select: { id: true } });
      const orderId = { in: orders.map(o => o.id) };
      await prisma.$transaction([
        prisma.lineShopPayment.deleteMany({ where: { lineUserId: uid, orderId } }),
        prisma.orderItem.deleteMany({ where: { orderId } }),
        prisma.order.deleteMany({ where: { id: orderId } }),
        prisma.lineChatSession.deleteMany({ where: { lineUserId: uid } }),
        prisma.productPriceTier.deleteMany({ where: { product: { productId: key } } }),
        prisma.product.deleteMany({ where: { productId: key } }),
      ]);
    } finally { await prisma.$disconnect(); }
  });

  const product = await prisma.product.create({
    data: {
      productId: key, sku: key, name: '牛肉凍乾', price: 888,
      priceTiers: { create: variants.map((variant, i) => ({
        shopifyVariantId: variant.id, weightGrams: Number.parseInt(variant.title, 10), unit: '克',
        sku: key + i, price: 999, status: i ? 'active' : 'archived',
      })) },
    },
    include: { priceTiers: { orderBy: { weightGrams: 'asc' } } },
  });
  const [a, b] = product.priceTiers;
  const [first] = await shop.listCheckoutReadyLineShopProducts('all');
  assert.equal(first.variantId, variants[1].id);
  assert.equal((await shop.addLineShopItem(uid, variants[0].id)).ok, false);
  await prisma.productPriceTier.update({ where: { id: a.id }, data: { status: 'active' } });
  for (const v of variants) assert.ok((await shop.addLineShopItem(uid, v.id)).ok);
  assert.equal(await shop.changeLineShopCartQuantity(uid, variants[0].id, 1, 2), undefined);
  await shop.startLineShopCheckout('local', uid);
  for (const text of ['陳小安 0900000000', '合成門市 001234']) {
    assert.ok(await shop.handleLineShopMessage('local', uid, text));
  }
  await prisma.product.update({ where: { id: product.id }, data: { status: 'inactive' } });
  assert.ok(await shop.handleLineShopMessage('local', uid, '確認下單'));
  assert.match(reply, /無法購買/);
  assert.equal(await prisma.lineShopPayment.count({ where: { lineUserId: uid } }), 0);
  await prisma.product.update({ where: { id: product.id }, data: { status: 'active' } });
  assert.ok(await shop.handleLineShopMessage('local', uid, '確認下單'));
  assert.match(reply, /應付 NT\$817/);
  const payments = await prisma.lineShopPayment.findMany({
    where: { lineUserId: uid },
    include: { order: { include: { items: { orderBy: { weightGrams: 'asc' } } } } },
  });
  assert.equal(payments.length, 1);
  const [{ status, amount, order }] = payments;
  assert.deepEqual([status, amount, order.subtotal, order.shippingFee, order.total], ['transfer', 817, 757, 60, 817]);
  assert.deepEqual(order.items.map(i => [i.variantKey, i.sku, i.quantity, i.unitPrice, i.subtotal]), [
    [a.id, a.sku, 2, 199, 398], [b.id, b.sku, 1, 359, 359],
  ]);
});
