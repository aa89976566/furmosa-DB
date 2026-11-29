import assert from 'node:assert/strict';
import test from 'node:test';
import { prisma } from '@/lib/prisma';
import { handleLinePostback } from '@/lib/line/postback-actions';
import {
  LINE_SHOP_711_FEE,
  LINE_SHOP_FREE_SHIPPING_THRESHOLD,
  addLineShopProductToDraft,
  computeLineShopCartSummary,
  buildLineShopCartMessages,
  buildLineShopCheckoutPrompt,
  handleLineShopMessage,
  planLineShopCheckoutExit,
  planLineShopCartMutation,
  planLineShopProductAddition,
  parseLineShopTextAction,
  resolveLineShopShipping,
  resetLineShopDraftAfterCartEdit,
  shopCartSubtotal,
  updateLineShopCartItems,
} from '@/lib/line/shop-checkout';

test('LINE shop cart item controls update only the selected variant within bounds', () => {
  const original = [
    { productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '45g', price: 299, quantity: 2 },
    { productId: 'p2', title: '牛肉凍乾', variantId: 'v2', variantTitle: '30g', price: 195, quantity: 1 },
  ];

  assert.deepEqual(updateLineShopCartItems(original, 'v1', 'increment').map((item) => item.quantity), [3, 1]);
  assert.deepEqual(updateLineShopCartItems(original, 'v1', 'decrement').map((item) => item.quantity), [1, 1]);
  assert.deepEqual(updateLineShopCartItems(original, 'v2', 'decrement').map((item) => item.variantId), ['v1']);
  assert.deepEqual(updateLineShopCartItems(original, 'v1', 'remove').map((item) => item.variantId), ['v2']);
  assert.deepEqual(updateLineShopCartItems(original, 'missing', 'remove'), original);
  assert.equal(updateLineShopCartItems([{ ...original[0], quantity: 99 }], 'v1', 'increment')[0].quantity, 99);
  assert.deepEqual(original.map((item) => item.quantity), [2, 1]);
});

test('editing a LINE shop cart clears stale checkout and recipient fields', () => {
  const items = [{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g', price: 299, quantity: 2 }];
  assert.deepEqual(resetLineShopDraftAfterCartEdit({
    items,
    checkoutKey: 'session-1',
    shippingMode: '711',
    recipientName: '王小明',
    phone: '0912345678',
    addressOrStore: '示範門市 123456',
    orderId: 'order-1',
    orderNumber: 'LINE-000001',
  }, items), { items });
});

test('pending payment locks the cart while no-op edits preserve checkout state', () => {
  const item = { productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g', price: 299, quantity: 2 };
  const pending = {
    items: [item], checkoutKey: 'session-1', shippingMode: '711' as const,
    recipientName: '王小明', phone: '0912345678', addressOrStore: '示範門市 123456',
    orderId: 'order-1', orderNumber: 'LINE-000001',
  };

  assert.deepEqual(planLineShopCartMutation('ASK_LAST5', pending, 'v', 'increment'), {
    status: 'locked', draft: pending,
  });
  assert.deepEqual(planLineShopCartMutation('ASK_PHONE', pending, 'missing', 'remove'), {
    status: 'unchanged', draft: pending,
  });
  assert.deepEqual(planLineShopCartMutation('ASK_PHONE', { ...pending, items: [{ ...item, quantity: 99 }] }, 'v', 'increment').status, 'unchanged');
});

test('adding from a product card shares the cart quantity cap', () => {
  const product = {
    id: 'p', title: '雞霸', handle: 'jiba', productType: '寵物零食', tags: ['零食'],
    imageUrl: null, variantId: 'v', variantTitle: '45g', price: 299, available: true,
  };
  const capped = addLineShopProductToDraft({
    items: [{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g', price: 299, quantity: 99 }],
  }, product);
  assert.equal(capped.items[0].quantity, 99);
  assert.equal(addLineShopProductToDraft({ items: [] }, product).items[0].quantity, 1);

  const pending = {
    items: [], checkoutKey: 'session-1', shippingMode: '711' as const,
    recipientName: '王小明', phone: '0912345678', addressOrStore: '示範門市 123456',
    orderId: 'order-1', orderNumber: 'LINE-000001',
  };
  assert.equal(planLineShopProductAddition('ASK_LAST5', pending, product).status, 'locked');
  assert.equal(planLineShopProductAddition('CART', capped, product).status, 'unchanged');
  assert.equal(planLineShopProductAddition('CART', { items: [] }, product).status, 'updated');
});

test('large LINE carts split into payload-safe bubbles without losing items', () => {
  const items = Array.from({ length: 40 }, (_, index) => ({
    productId: `p${index}`, title: `商品名稱${String(index).padStart(2, '0')}`,
    variantId: `v${index}`, variantTitle: '單一規格', price: 100 + index, quantity: 1,
  }));
  const messages = buildLineShopCartMessages({ items });
  assert.ok(messages.length <= 5);
  const bubbles = messages.flatMap((message) => {
    assert.equal(message.type, 'flex');
    const contents = message.contents as { type?: string; contents?: Record<string, unknown>[] };
    return contents.type === 'carousel' ? contents.contents ?? [] : [contents];
  });
  for (const bubble of bubbles) assert.ok(Buffer.byteLength(JSON.stringify(bubble)) < 30_000);
  const raw = JSON.stringify(messages);
  for (const item of items) assert.match(raw, new RegExp(item.title));
  assert.match(raw, /jd=shop_checkout/);
});

test('LINE shop subtotal sums quantity', () => {
  assert.equal(shopCartSubtotal([{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '單一規格', price: 299, quantity: 2 }]), 598);
});

test('LINE shop cart summary reports shipping threshold boundary', () => {
  const item = (price: number) => ({
    productId: 'p', title: '商品', variantId: 'v', variantTitle: '單一規格',
    price, quantity: 1,
  });
  assert.deepEqual(computeLineShopCartSummary([item(1198)]), {
    subtotal: 1198,
    shippingMode: '711',
    shippingFee: 60,
    shippingLabel: '7-ELEVEN 取貨',
    freeShippingGap: 1,
    total: 1258,
  });
  assert.equal(computeLineShopCartSummary([item(1199)]).shippingMode, 'home');
  assert.equal(computeLineShopCartSummary([item(1199)]).freeShippingGap, 0);
  assert.equal(computeLineShopCartSummary([item(1200)]).shippingFee, 0);
});

test('LINE shop cart reply keeps shipping and fee together with postback actions', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{
      productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '單一規格',
      price: 330, quantity: 1,
    }],
  }));
  assert.match(raw, /7-ELEVEN 取貨，運費 NT\$60/);
  assert.match(raw, /再買 NT\$869/);
  assert.match(raw, /"type":"flex"/);
  assert.match(raw, /尚未下單/);
  assert.match(raw, /jd=shop_checkout/);
  assert.match(raw, /jd=shop_home/);
  assert.match(raw, /jd=shop_increment(?:&|&amp;)variant=v/);
  assert.match(raw, /jd=shop_decrement(?:&|&amp;)variant=v/);
  assert.match(raw, /jd=shop_remove(?:&|&amp;)variant=v/);
  assert.doesNotMatch(raw, /"type":"message"/);
  assert.match(raw, /應付合計 NT\$[\d,]+/);
});

test('LINE shop cart shows variant and total quantity on desktop', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{
      productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g',
      price: 299, quantity: 2,
    }],
  }));
  assert.match(raw, /雞霸｜45g × 2/);
  assert.match(raw, /購物車 2 件｜小計 NT\$598/);
});

test('LINE shop empty cart has a desktop-safe route back to categories', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({ items: [] }));
  assert.match(raw, /"type":"flex"/);
  assert.match(raw, /jd=shop_home/);
  assert.doesNotMatch(raw, /quickReply/);
});

test('LINE shop below threshold uses 7-ELEVEN and NT$60', () => {
  assert.deepEqual(resolveLineShopShipping(LINE_SHOP_FREE_SHIPPING_THRESHOLD - 1), {
    mode: '711', fee: LINE_SHOP_711_FEE, label: '7-ELEVEN 取貨',
  });
});

test('LINE shop at threshold uses free home delivery', () => {
  assert.deepEqual(resolveLineShopShipping(LINE_SHOP_FREE_SHIPPING_THRESHOLD), {
    mode: 'home', fee: 0, label: '宅配免運',
  });
});


const checkoutDraft = {
  items: [{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g', price: 299, quantity: 2 }],
  checkoutKey: 'checkout-1', shippingMode: '711' as const, recipientName: '王小明',
  phone: '0912345678', addressOrStore: '示範門市 123456', otherField: 'preserve me',
};

test('checkout exit preserves cart items and removes only checkout fields at all three prompts', () => {
  for (const step of ['ASK_NAME', 'ASK_PHONE', 'ASK_DESTINATION']) {
    assert.deepEqual(planLineShopCheckoutExit(step, checkoutDraft, 'checkout-1'), {
      status: 'reset', draft: { items: checkoutDraft.items, otherField: 'preserve me' },
    });
    assert.equal(planLineShopCheckoutExit(step, checkoutDraft).status, 'reset');
  }
});

test('checkout exit handles stale and repeated postbacks without modifying a cart or newer checkout', () => {
  assert.equal(planLineShopCheckoutExit('ASK_PHONE', checkoutDraft, 'checkout-old').status, 'stale');
  assert.equal(planLineShopCheckoutExit('CART', { items: checkoutDraft.items }, 'checkout-1').status, 'cart');
});

test('checkout exit protects pending orders even with incomplete or stale session details', () => {
  assert.equal(planLineShopCheckoutExit('ASK_LAST5', { items: [] }, 'checkout-old').status, 'locked');
  assert.equal(planLineShopCheckoutExit('ASK_DESTINATION', { ...checkoutDraft, orderId: 'order-1' }).status, 'locked');
});

test('checkout prompts include bounded LINE postbacks and advertise both typed commands', () => {
  const prompt = buildLineShopCheckoutPrompt('收件人姓名？', 'checkout-1');
  assert.match(prompt.text, /回購物車.*取消結帳/);
  const actions = prompt.quickReply.items.map(({ action }) => action);
  assert.deepEqual(actions.map((action) => action.label), ['回購物車', '取消結帳']);
  for (const action of actions) {
    assert.equal(action.type, 'postback');
    assert.equal(new URLSearchParams(action.data).get('checkout'), 'checkout-1');
    assert.ok(Buffer.byteLength(action.data) <= 300);
    assert.ok(action.label.length <= 20);
  }
});


test('desktop commands and mobile postbacks share a guarded checkout transition', async (t) => {
  const session = {
    id: 'session-1', lineUserId: 'test-user', flow: 'shop', step: 'ASK_PHONE',
    payload: JSON.stringify(checkoutDraft), updatedAt: new Date(),
  };
  const updates: string[] = [];
  let existingOrder: { id: string; orderNumber: string } | null = null;
  const tx = {
    $executeRaw: async () => 1,
    lineChatSession: {
      findUnique: async () => session,
      update: async ({ data }: { data: { step: string; payload: string } }) => {
        updates.push(data.step);
        Object.assign(session, data);
      },
    },
    order: { findUnique: async () => existingOrder },
  };
  t.mock.method(prisma, '$transaction', async (action: (client: typeof tx) => Promise<unknown>) => action(tx));
  t.mock.method(globalThis, 'fetch', async () => {
    assert.fail('checkout tests must never send LINE messages');
  });

  assert.equal(await handleLineShopMessage('test-token', 'test-user', '  回購物車  '), true);
  await handleLinePostback('test-token', 'test-user', 'jd=shop_cancel_checkout&checkout=checkout-1');
  assert.deepEqual(updates, ['CART']);
  assert.deepEqual(JSON.parse(session.payload), { items: checkoutDraft.items, otherField: 'preserve me' });

  session.step = 'ASK_DESTINATION';
  session.payload = JSON.stringify({ ...checkoutDraft, checkoutKey: 'checkout-2', checkoutStartedAt: 2000 });
  await handleLinePostback('test-token', 'test-user', 'jd=shop_back_to_cart&checkout=checkout-1');
  await handleLineShopMessage('test-token', 'test-user', '取消結帳', 1000);
  assert.deepEqual(updates, ['CART']);

  existingOrder = { id: 'existing-order', orderNumber: 'LINE-000001' };
  await handleLineShopMessage('test-token', 'test-user', '取消結帳', 3000);
  assert.equal(session.step, 'ASK_DESTINATION');
  assert.deepEqual(updates, ['CART']);

  existingOrder = null;
  await handleLinePostback('test-token', 'test-user', 'jd=shop_cancel_checkout&checkout=checkout-2');
  assert.deepEqual(updates, ['CART', 'CART']);
});


test('desktop shop commands map to the same validated actions as mobile', () => {
  assert.equal(parseLineShopTextAction('商品 11'), 'jd=shop_product&variant=11');
  assert.equal(parseLineShopTextAction('加購 11 3'), 'jd=shop_add&variant=11&quantity=3');
  assert.equal(parseLineShopTextAction('減少 11'), 'jd=shop_decrement&variant=11');
  assert.equal(parseLineShopTextAction('移除 11'), 'jd=shop_remove&variant=11');
  assert.equal(parseLineShopTextAction('逛禮品 2'), 'jd=shop_more&category=gifts&page=2');
  assert.equal(parseLineShopTextAction('我要結帳'), 'jd=shop_checkout');
  assert.equal(parseLineShopTextAction('加購 11 100'), null);
  assert.equal(parseLineShopTextAction('0912345678'), null);
});

test('multi-unit adds preserve the chosen variant and enforce the cart cap', () => {
  const product = {
    id: 'p', title: '雞霸', handle: 'jiba', productType: '寵物零食', tags: [],
    imageUrl: null, variantId: '11', variantTitle: '45g', price: 299, available: true,
  };
  const draft = addLineShopProductToDraft({ items: [] }, product, 98);
  assert.equal(draft.items[0]?.quantity, 98);
  assert.equal(addLineShopProductToDraft(draft, product, 3).items[0]?.quantity, 99);
  assert.equal(addLineShopProductToDraft(draft, product, 0), draft);
});

test('destination input saves a review step without creating an order, and stale confirmation changes nothing', async (t) => {
  const now = Date.now();
  const session = {
    id: 'session-1', lineUserId: 'test-user', flow: 'shop', step: 'ASK_DESTINATION',
    payload: JSON.stringify({ ...checkoutDraft, checkoutStartedAt: now - 1 }), updatedAt: new Date(now),
  };
  const updates: string[] = [];
  const tx = {
    $executeRaw: async () => 1,
    lineChatSession: {
      findUnique: async () => session,
      update: async ({ data }: { data: { step: string; payload: string } }) => {
        updates.push(data.step);
        Object.assign(session, data);
      },
    },
    order: {
      findUnique: async () => null,
      create: async () => assert.fail('unexpected order creation'),
    },
  };
  const original = Object.getOwnPropertyDescriptor(prisma, 'lineChatSession');
  Object.defineProperty(prisma, 'lineChatSession', {
    configurable: true, value: { findUnique: async () => session },
  });
  t.after(() => {
    if (original) Object.defineProperty(prisma, 'lineChatSession', original);
    else Reflect.deleteProperty(prisma, 'lineChatSession');
  });
  t.mock.method(prisma, '$transaction', async (action: (client: typeof tx) => Promise<unknown>) => action(tx));
  t.mock.method(globalThis, 'fetch', async () => assert.fail('must never send LINE messages'));

  await handleLineShopMessage('test-token', 'test-user', '確認下單', now);
  assert.deepEqual(updates, []);
  await handleLineShopMessage('test-token', 'test-user', '測試門市 123456', now);
  assert.deepEqual(updates, ['CONFIRM_ORDER']);
  assert.equal(JSON.parse(session.payload).addressOrStore, '測試門市 123456');

  await handleLinePostback('test-token', 'test-user', 'jd=shop_confirm&checkout=old-checkout');
  await handleLineShopMessage('test-token', 'test-user', '確認下單', now - 2);
  assert.deepEqual(updates, ['CONFIRM_ORDER']);
  await handleLineShopMessage('test-token', 'test-user', '取消結帳', now);
  assert.deepEqual(updates, ['CONFIRM_ORDER', 'CART']);
  assert.deepEqual(JSON.parse(session.payload).items, checkoutDraft.items);
});

test('order review displays fees and total with checkout-bound confirmation controls', () => {
  const draft = { ...checkoutDraft, orderId: undefined, orderNumber: undefined };
  const review = JSON.stringify(buildLineShopCartMessages(draft, { confirmOrder: true }));
  assert.match(review, /確認訂單/);
  assert.match(review, /NT\$60/);
  assert.match(review, /應付合計 NT\$658/);
  assert.match(review, /jd=shop_confirm&checkout=checkout-1/);
  assert.match(review, /jd=shop_cancel_checkout&checkout=checkout-1/);
  assert.doesNotMatch(review, /shop_increment|0912345678/);
});

test('confirming the same checkout twice creates one unpaid order with shipping details', async (t) => {
  const keys = {
    JIBA_TRANSFER_BANK_NAME: 'fixture-bank',
    JIBA_TRANSFER_BANK_CODE: 'fixture-code',
    JIBA_TRANSFER_ACCOUNT: 'fixture-only',
  };
  for (const [key, value] of Object.entries(keys)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const session = {
    id: 'session-1', lineUserId: 'test-user', flow: 'shop', step: 'CONFIRM_ORDER',
    payload: JSON.stringify(checkoutDraft), updatedAt: new Date(),
  };
  let createdData: Record<string, unknown> | undefined;
  const order = { id: 'order-1', orderNumber: 'LINE-000001', total: 658 };
  const tx = {
    $executeRaw: async () => 1,
    lineChatSession: {
      findUnique: async () => session,
      update: async ({ data }: { data: { step: string; payload: string } }) => Object.assign(session, data),
    },
    order: {
      findUnique: async () => createdData ? order : null,
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        assert.equal(createdData, undefined);
        createdData = data;
        return order;
      },
    },
    customer: { findFirst: async () => null },
    productPriceTier: {
      findMany: async () => [{ shopifyVariantId: 'v', productId: 'p', product: { name: '雞霸' } }],
    },
  };
  t.mock.method(prisma, '$transaction', async (action: (client: typeof tx) => Promise<unknown>) => action(tx));
  t.mock.method(globalThis, 'fetch', async () => assert.fail('must never send LINE messages'));

  await handleLinePostback('test-token', 'test-user', 'jd=shop_confirm&checkout=checkout-1');
  await handleLinePostback('test-token', 'test-user', 'jd=shop_confirm&checkout=checkout-1');
  assert.equal(session.step, 'ASK_LAST5');
  assert.equal(createdData?.paymentStatus, 'unpaid');
  assert.equal(createdData?.externalOrderId, 'checkout-1');
  assert.equal(createdData?.shippingFee, 60);
  assert.equal(createdData?.cvsStoreName, checkoutDraft.addressOrStore);
  assert.equal(createdData?.total, 658);
});
