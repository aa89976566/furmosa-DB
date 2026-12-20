import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import type { LineShopDraft } from '../chat-session';
import { buildShopHomeMessages, buildShopProductDetailMessages, buildShopProductMessages } from '../shop-flex';

type Session = { lineUserId: string; flow: string; step: string; payload: string; updatedAt: Date };
type OrderInput = {
  orderNumber: string; total: number; subtotal: number; shippingFee: number; shippingMethod: string;
  items: { create: Array<{
    productId: string; productName: string; variantKey: string; sku: string;
    unitPrice: number; quantity: number; subtotal: number;
  }> };
};

test('LINE options carry one current price and exact HQ identity through checkout', async t => {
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
  const user = 'local';
  const variant = (id: number, price: number, title = id + 'g', available = true) => ({ id, title, price, available });
  const a = variant(10, 199, '50g');
  const b = variant(11, 359, '100g');
  const product = { id: 1, title: '凍乾', handle: 'freeze', body_html: '<p>單一肉源</p>', variants: [a, b] };
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /\/collections\/.*\/products\.json/);
    return Response.json({ products: [product] });
  });
  const tier = (id: number) => ({
    id: 'tier-' + id, shopifyVariantId: String(id), productId: 'hq', product: { name: '牛肉凍乾' },
    price: 999, sku: 'sku-' + id, unit: '克',
  });
  let tiers = [tier(10), tier(11)];
  let onWrite: typeof tiers | undefined;
  let session: Session | undefined;
  let reply = '';
  let card = false;
  const orders: OrderInput[] = [];
  const amounts: number[] = [];
  const save = (create: Session) => { session = { ...create, updatedAt: new Date() }; };
  const draft = (): LineShopDraft => JSON.parse(session!.payload);
  const respond = async (_token: string, messages: unknown) => { reply = JSON.stringify(messages); };
  substitute('@/lib/line/reply', { replyLineMessage: respond, replyLineText: respond });
  substitute('@/lib/line/bind-customer', { findCustomerByLineUserId: async () => null });
  substitute('@/lib/campaigns/jiba-two-piece/transfer-env', { requireJibaTransferAccount: () =>
    ({ bankName: '模擬銀行', bankCode: '000', account: 'synthetic' }) });
  const tx = {
    productPriceTier: { findMany: async () => onWrite ?? tiers },
    $executeRaw: async () => 1,
    lineShopPayment: { findFirst: async () => null },
    order: {
      findUnique: async () => null, findFirst: async () => null,
      create: async ({ data }: { data: OrderInput }) => {
        orders.push(data);
        return { ...data, id: 'local-order' };
      },
    },
  };
  substitute('@/lib/prisma', { prisma: {
    $transaction: async (run: (db: typeof tx) => unknown) => run(tx),
    productPriceTier: { findMany: async ({ where }: { where: { status: string; product: unknown } }) => {
      assert.equal(where.status, 'active');
      assert.deepEqual(where.product, { status: 'active', productCategory: 'STANDARD' });
      return tiers;
    } },
    lineShopPayment: tx.lineShopPayment,
    lineChatSession: {
      findUnique: async () => session,
      upsert: async ({ create }: { create: Session }) => save(create),
      updateMany: async ({ data }: { data: Partial<Session> }) => {
        save({ ...session!, ...data });
        return { count: 1 };
      },
    },
    order: { findUnique: async () => {
      const order = orders.at(-1)!;
      return { ...order, id: 'local-order', items: order.items.create, lineShopPayment: {
        amount: amounts.at(-1), lineUserId: user, status: card ? 'ready' : 'transfer',
        expiresAt: new Date(Date.now() + 60_000),
      } };
    } },
  } });
  substitute('@/lib/line/shop-card-payment-service', {
    acceptsLineShopCardPayments: () => card,
    registerLineShopPayment: async (_db: unknown, order: OrderInput) => amounts.push(order.total),
    lineShopPaymentUrl: () => 'https://example.test/checkout',
  });
  const shop = load('@/lib/line/shop-checkout') as typeof import('../shop-checkout');
  const send = async (text: string) => {
    reply = '';
    assert.equal(await shop.handleLineShopMessage('local', user, text), true);
    return reply;
  };
  const cart = async () => JSON.stringify(await shop.getLineShopCartMessages(user));
  const prepare = async () => {
    session = undefined;
    product.variants = [a, b];
    tiers = [tier(10), tier(11)];
    onWrite = undefined;
    card = false;
    assert.ok((await shop.addLineShopItem(user, '11')).ok);
    await shop.startLineShopCheckout('local', user);
    await send('陳小安 0900000000');
    assert.match(await send('合成門市 001234'), /確認取貨資料/);
  };

  await t.test('one listing opens real details, each eligible variant has its own action', async () => {
    product.variants = [variant(9, 110), a, b, variant(12, 150, '售完', false), variant(13, 0), variant(14, 110.5)];
    tiers = [tier(10), tier(11), tier(12), tier(13), tier(14)];
    const list = await shop.listCheckoutReadyLineShopProducts('snacks');
    assert.equal(list.length, 1);
    assert.equal(list[0].variantId, '10');
    const listing = JSON.stringify(buildShopProductMessages('snacks', list));
    assert.match(listing, /jd=shop_product&variant=10&category=snacks/);
    assert.doesNotMatch(listing, /jd=shop_add/);
    const detail = await shop.findCheckoutReadyLineShopProduct('11', 'snacks');
    assert.ok(detail);
    const body = JSON.stringify(buildShopProductDetailMessages(detail, 'snacks'));
    assert.match(body, /單一肉源/);
    assert.match(body, /jd=shop_add&variant=10&category=snacks.*50g.*NT\$199/);
    assert.match(body, /jd=shop_add&variant=11&category=snacks.*100g.*NT\$359/);
    assert.doesNotMatch(body, /售完|jd=shop_add&variant=(?:9|12|13|14)&/);
    for (const id of ['9', '12', '13', '14']) {
      assert.equal(await shop.findCheckoutReadyLineShopProduct(id, 'snacks'), undefined);
      assert.equal((await shop.addLineShopItem(user, id, 'snacks')).ok, false);
    }
    assert.equal(session, undefined);
  });

  await t.test('a sixth option is reachable without adding, budget filters options not entire products', async () => {
    product.variants = [a, b, variant(12, 99), variant(13, 160), variant(14, 179), variant(15, 225)];
    tiers = product.variants.map(v => tier(v.id));
    const [budget] = await shop.listCheckoutReadyLineShopProducts('budget');
    assert.deepEqual(budget.variants?.map(v => v.id), ['12']);
    assert.equal((await shop.addLineShopItem(user, '11', 'budget')).ok, false);
    const page = async (id: string) => {
      const option = await shop.findCheckoutReadyLineShopProduct(id);
      assert.ok(option);
      const result = JSON.stringify(buildShopProductDetailMessages(option));
      assert.ok(Buffer.byteLength(result) < 10_000);
      return result;
    };
    assert.match(await page('10'), /下一頁規格.*jd=shop_product&variant=15&category=all/);
    assert.match(await page('15'), /jd=shop_add&variant=15.*上一頁規格.*jd=shop_product&variant=10/);
    assert.equal(session, undefined);
  });

  await t.test('two sizes stay separate from cart controls through transfer order and amount', async () => {
    product.variants = [a, b];
    assert.ok((await shop.addLineShopItem(user, '10')).ok);
    assert.ok((await shop.addLineShopItem(user, '11')).ok);
    assert.equal(await shop.changeLineShopCartQuantity(user, '10', 1, 2), undefined);
    assert.match(await cart(), /50g.*單價 NT\$199.*NT\$398.*100g.*單價 NT\$359.*NT\$757.*NT\$60.*NT\$817/);
    await shop.startLineShopCheckout('local', user);
    await send('陳小安 0900000000');
    assert.match(await send('合成門市 001234'), /50g NT\$199 ×2.*100g NT\$359 ×1.*NT\$757.*NT\$60.*NT\$817/);
    assert.match(await send('確認下單'), /應付 NT\$817.*模擬銀行/);
    const order = orders.at(-1)!;
    assert.deepEqual(order.items.create.map(item => [
      item.variantKey, item.sku, item.productName, item.quantity, item.unitPrice, item.subtotal,
    ]), [['tier-10', 'sku-10', '牛肉凍乾｜50g', 2, 199, 398], ['tier-11', 'sku-11', '牛肉凍乾｜100g', 1, 359, 359]]);
    assert.deepEqual([order.subtotal, order.shippingFee, order.total, amounts.at(-1)], [757, 60, 817, 817]);
  });

  await t.test('website deal never discounts LINE items, payment preview matches order above shipping threshold', async () => {
    session = undefined;
    card = true;
    assert.match(JSON.stringify(buildShopHomeMessages()), /5 包 9 折（官網限定）/);
    for (let i = 0; i < 5; i++) assert.ok((await shop.addLineShopItem(user, '10', 'five_pack')).ok);
    assert.match(await cart(), /官網限定優惠.*NT\$995.*NT\$60.*NT\$1,055/);
    assert.ok((await shop.addLineShopItem(user, '11', 'five_pack')).ok);
    await shop.startLineShopCheckout('local', user);
    await send('陳小安 0900000000');
    const text = await send('台中市中區模擬路1號');
    assert.match(text, /牛肉凍乾｜50g NT\$199 ×5.*100g NT\$359 ×1.*宅配.*NT\$1,354.*運費 NT\$0.*應付總額 NT\$1,354/);
    const order = orders.at(-1)!;
    assert.deepEqual([order.subtotal, order.shippingFee, order.total, amounts.at(-1)], [1354, 0, 1354, 1354]);
  });

  await t.test('a new price at final confirmation stops order creation and resets stale shipping', async () => {
    await prepare();
    const previous = orders.length;
    product.variants = [a, { ...b, price: 1200 }];
    assert.match(await send('確認下單'), /價格或規格已更新.*重新確認.*宅配免運.*NT\$1,200/);
    assert.equal(session?.step, 'CART');
    assert.equal(draft().checkoutKey, undefined);
    assert.equal(draft().storeId, undefined);
    assert.equal(orders.length, previous);
  });

  await t.test('price changes block the card path before creating a payment link too', async () => {
    session = undefined;
    card = true;
    product.variants = [a, b];
    assert.ok((await shop.addLineShopItem(user, '10')).ok);
    const previous = orders.length;
    await shop.startLineShopCheckout('local', user);
    await send('陳小安 0900000000');
    product.variants = [{ ...a, price: 250 }, b];
    const response = await send('合成門市 001234');
    assert.match(response, /價格或規格已更新.*重新確認.*NT\$250/);
    assert.doesNotMatch(response, /前往綠界付款/);
    assert.equal(orders.length, previous);
  });

  await t.test('cart with long option names, image URLs and navigation stays within one bubble', () => {
    const messages = shop.buildLineShopCartMessages({
      items: Array.from({ length: 10 }, (_, i) => ({
        title: '狗狗凍乾牛肉山羊奶餅乾', productId: '1000', variantId: '1234567891234567' + i,
        variantTitle: '100g 狗狗牛肉原味餅乾綜合包（大）', price: 360, quantity: 8,
        imageUrl: 'https://example.test/' + 'a'.repeat(160) + '.jpg', category: 'weekly',
      })),
    }, undefined, 2);
    assert.equal(messages[0].type, 'flex');
    const bubble = JSON.stringify(messages[0].contents);
    assert.ok(Buffer.byteLength(bubble) < 12_000);
    assert.match(bubble, /上一頁.*下一頁/);
  });

  for (const issue of ['sold out', 'missing', 'duplicate', 'remapped in cart', 'remapped at write', 'unlinked at write', 'duplicate at write']) {
    await t.test(issue + ' prevents checkout without substituting a sibling', async () => {
      await prepare();
      const previous = orders.length;
      if (issue === 'sold out') product.variants = [a, { ...b, available: false }];
      if (issue === 'missing') tiers = [tier(10)];
      if (issue === 'duplicate') tiers = [tier(10), tier(11), tier(11)];
      if (issue === 'remapped in cart') {
        tiers = [{ ...tier(11), id: 'changed' }];
        assert.equal((await shop.addLineShopItem(user, '11')).ok, false);
        assert.match((await shop.changeLineShopCartQuantity(user, '11', 1, 2))!, /規格已更新/);
      }
      if (issue === 'remapped at write') onWrite = [{ ...tier(11), id: 'changed' }];
      if (issue === 'unlinked at write') onWrite = [];
      if (issue === 'duplicate at write') onWrite = [tier(11), tier(11)];
      const response = await send('確認下單');
      assert.match(response, /無法購買.*100g.*改選其他規格.*jd=shop_cart/);
      assert.doesNotMatch(response, /HQ|Shopify|模擬銀行|規格對應/);
      assert.equal(orders.length, previous);
      assert.equal(draft().items[0].variantId, '11');
    });
  }
});
