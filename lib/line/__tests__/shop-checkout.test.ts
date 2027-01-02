import assert from 'node:assert/strict';
import test from 'node:test';
import type { LineShopDraft } from '@/lib/line/chat-session';
import {
  LINE_SHOP_711_FEE,
  LINE_SHOP_FREE_SHIPPING_THRESHOLD,
  computeLineShopCartSummary,
  buildLineShopCartMessages,
  lineShopPaymentText,
  lineShopOrderCreationErrorText,
  isLineSessionUniqueConflict,
  lineCartAddSessionDecision,
  mergedCartCategory,
  priceLineShopOrderItems,
  revalidateLineShopDraft,
  refreshedShopMessages,
  resolveLineShopShipping,
  runLineCartCas,
  shopCartSubtotal,
} from '@/lib/line/shop-checkout';

test('LINE shop subtotal sums quantity', () => {
  assert.equal(shopCartSubtotal([{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '單一規格', price: 299, quantity: 2 }]), 598);
});

test('LINE shop cart summary reports shipping threshold boundary', () => {
  const item = (price: number) => ({
    productId: 'p', title: '商品', variantId: 'v', variantTitle: '單一規格',
    price, quantity: 1,
  });
  assert.deepEqual(computeLineShopCartSummary([item(1198)]), {
    regularSubtotal: 1198,
    eligibleQuantity: 0,
    discount: 0,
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

test('five-pack discount is applied before the free-shipping threshold', () => {
  const summary = computeLineShopCartSummary([{
    productId: 'p1',
    title: '雞霸',
    variantId: 'v1',
    variantTitle: '單一規格',
    price: 165,
    quantity: 8,
    category: 'weekly',
  }]);

  assert.equal(summary.regularSubtotal, 1320);
  assert.equal(summary.discount, 128);
  assert.equal(summary.subtotal, 1192);
  assert.equal(summary.shippingMode, '711');
  assert.equal(summary.shippingFee, 60);
  assert.equal(summary.freeShippingGap, 7);
  assert.equal(summary.total, 1252);
});

test('LINE shop applies five-pack discount inside the native cart', () => {
  const items = [
    { productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格', price: 165, quantity: 3, category: 'weekly' as const },
    { productId: 'p2', title: '鴨脖', variantId: 'v2', variantTitle: '單一規格', price: 75, quantity: 2, category: 'five_pack' as const },
    { productId: 'p3', title: '玩具', variantId: 'v3', variantTitle: '單一規格', price: 200, quantity: 1, category: 'toys' as const },
  ];
  assert.deepEqual(computeLineShopCartSummary(items), {
    regularSubtotal: 845,
    eligibleQuantity: 5,
    discount: 62,
    subtotal: 783,
    shippingMode: '711',
    shippingFee: 60,
    shippingLabel: '7-ELEVEN 取貨',
    freeShippingGap: 416,
    total: 843,
  });
  const raw = JSON.stringify(buildLineShopCartMessages({ items }));
  assert.match(raw, /任選 5 包 9 折/);
  assert.match(raw, /−NT\$62/);
  assert.match(raw, /應付總額/);
  assert.match(raw, /NT\$843/);
});

test('HQ order lines use the same discounted subtotal as the LINE cart', () => {
  const items = [
    { productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格', price: 165, quantity: 3, category: 'weekly' as const },
    { productId: 'p2', title: '鴨脖', variantId: 'v2', variantTitle: '單一規格', price: 75, quantity: 2, category: 'five_pack' as const },
    { productId: 'p3', title: '玩具', variantId: 'v3', variantTitle: '單一規格', price: 200, quantity: 1, category: 'toys' as const },
  ];
  const summary = computeLineShopCartSummary(items);
  const priced = priceLineShopOrderItems(items);

  assert.deepEqual(priced.map(({ item, unitPrice, subtotal }) => ({
    variantId: item.variantId,
    unitPrice,
    subtotal,
  })), [
    { variantId: 'v1', unitPrice: 149, subtotal: 447 },
    { variantId: 'v2', unitPrice: 68, subtotal: 136 },
    { variantId: 'v3', unitPrice: 200, subtotal: 200 },
  ]);
  assert.equal(priced.reduce((sum, item) => sum + item.subtotal, 0), summary.subtotal);
  assert.equal(summary.subtotal + summary.shippingFee, summary.total);
});

test('an unlinked HQ variant stops order creation with a recoverable customer message', () => {
  assert.equal(
    lineShopOrderCreationErrorText(new Error('SHOP_VARIANT_NOT_LINKED:雞霸、鴨脖')),
    '以下商品尚未完成 HQ 規格對應，訂單沒有建立：雞霸、鴨脖。請聯絡客服協助。',
  );
  assert.equal(
    lineShopOrderCreationErrorText(new Error('SHOP_VARIANT_NOT_LINKED:')),
    '以下商品尚未完成 HQ 規格對應，訂單沒有建立：未知商品。請聯絡客服協助。',
  );
  assert.equal(lineShopOrderCreationErrorText(new Error('DATABASE_TIMEOUT')), null);
});

test('a stale product card is replaced with the latest weekly cards', async () => {
  const requested: string[] = [];
  const messages = await refreshedShopMessages(async (category) => {
    requested.push(category);
    return category === 'weekly' ? [{
      id: 'new-product',
      title: '最新雞霸',
      handle: 'new-jiba',
      productType: '寵物零食',
      tags: ['本週優惠'],
      imageUrl: 'https://cdn.example.com/new-jiba.jpg',
      variantId: 'new-variant',
      variantTitle: '單一規格',
      price: 165,
      available: true,
    }] : [];
  });
  const raw = JSON.stringify(messages);

  assert.deepEqual(requested, ['weekly']);
  assert.match(raw, /這張商品卡已更新，目前無法加入購物車/);
  assert.match(raw, /最新雞霸/);
  assert.match(raw, /jd=shop_add&variant=new-variant&category=weekly/);
  assert.match(raw, /jd=shop_cart/);
});

test('repeated taps on one weekly item count as five packs without duplicate rows', () => {
  const items = [{
    productId: 'p1',
    title: '雞霸',
    variantId: 'v1',
    variantTitle: '單一規格',
    price: 165,
    quantity: 5,
    category: 'weekly' as const,
  }];
  const summary = computeLineShopCartSummary(items);

  assert.equal(items.length, 1);
  assert.equal(summary.eligibleQuantity, 5);
  assert.equal(summary.regularSubtotal, 825);
  assert.equal(summary.discount, 80);
  assert.equal(summary.subtotal, 745);
  assert.equal(summary.total, 805);
});

test('four weekly packs stay full price immediately below the discount threshold', () => {
  const summary = computeLineShopCartSummary([{
    productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格',
    price: 165, quantity: 4, category: 'weekly',
  }]);

  assert.equal(summary.eligibleQuantity, 4);
  assert.equal(summary.regularSubtotal, 660);
  assert.equal(summary.discount, 0);
  assert.equal(summary.subtotal, 660);
  assert.equal(summary.shippingFee, 60);
  assert.equal(summary.total, 720);
});

type FakeCartSnapshot = { version: number } | null;

function cloneCart<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cartAddMutation(payload: LineShopDraft) {
  const existing = payload.items.find(item => item.variantId === 'v1');
  if (existing) existing.quantity += 1;
  else payload.items.push({
    productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格',
    price: 165, quantity: 1, category: 'weekly',
  });
  return { status: 'write' as const, payload };
}

function twoPartyBarrier() {
  let arrivals = 0;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return async () => {
    arrivals += 1;
    if (arrivals === 2) release();
    await ready;
  };
}

function fakeCartStore(initialQuantity: number | null, barrier = false) {
  let state: { version: number; payload: LineShopDraft } | null = initialQuantity === null ? null : {
    version: 1,
    payload: { items: [{
      productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格',
      price: 165, quantity: initialQuantity, category: 'weekly' as const,
    }] },
  };
  let initialLoads = 0;
  const waitForBoth = twoPartyBarrier();
  return {
    load: async () => {
      const snapshot: FakeCartSnapshot = state ? { version: state.version } : null;
      const payload = cloneCart(state?.payload ?? { items: [] });
      initialLoads += 1;
      if (barrier && initialLoads <= 2) await waitForBoth();
      return { snapshot, payload };
    },
    commit: async (snapshot: FakeCartSnapshot, payload: LineShopDraft) => {
      if (!snapshot) {
        if (state) {
          const uniqueConflict = { code: 'P2002' };
          if (isLineSessionUniqueConflict(uniqueConflict)) return 'conflict' as const;
          throw uniqueConflict;
        }
        state = { version: 1, payload: cloneCart(payload) };
        return 'ok' as const;
      }
      if (!state || state.version !== snapshot.version) return 'conflict' as const;
      state = { version: state.version + 1, payload: cloneCart(payload) };
      return 'ok' as const;
    },
    read: () => cloneCart(state),
  };
}

test('LINE cart CAS creates the first cart item once', async () => {
  const store = fakeCartStore(null);
  const result = await runLineCartCas({
    load: store.load,
    mutate: cartAddMutation,
    commit: store.commit,
    sleep: async () => {},
  });

  assert.equal(result.status, 'committed');
  assert.equal(result.attempts, 1);
  assert.equal(store.read()?.payload.items[0]?.quantity, 1);
});

test('LINE cart CAS retries concurrent first-item creates without losing an add', async () => {
  const store = fakeCartStore(null, true);
  const add = () => runLineCartCas({
    load: store.load,
    mutate: cartAddMutation,
    commit: store.commit,
    sleep: async () => {},
  });
  const results = await Promise.all([add(), add()]);

  assert.deepEqual(results.map(result => result.attempts).sort(), [1, 2]);
  assert.equal(store.read()?.payload.items.length, 1);
  assert.equal(store.read()?.payload.items[0]?.quantity, 2);
});

test('LINE cart CAS keeps both concurrent adds across the five-pack threshold', async () => {
  const store = fakeCartStore(3, true);
  const add = () => runLineCartCas({
    load: store.load,
    mutate: cartAddMutation,
    commit: store.commit,
    sleep: async () => {},
  });
  const results = await Promise.all([add(), add()]);
  const saved = store.read();

  assert.deepEqual(results.map(result => result.attempts).sort(), [1, 2]);
  assert.equal(saved?.payload.items.length, 1);
  assert.equal(saved?.payload.items[0]?.quantity, 5);
  assert.equal(computeLineShopCartSummary(saved?.payload.items ?? []).discount, 80);
});

test('LINE cart CAS stops after three write conflicts without changing state', async () => {
  const original = { items: [{
    productId: 'p1', title: '雞霸', variantId: 'v1', variantTitle: '單一規格',
    price: 165, quantity: 3, category: 'weekly' as const,
  }] };
  let commits = 0;
  const result = await runLineCartCas({
    load: async () => ({ snapshot: { version: 1 }, payload: cloneCart(original) }),
    mutate: cartAddMutation,
    commit: async () => { commits += 1; return 'conflict'; },
    sleep: async () => {},
  });

  assert.deepEqual(result, { status: 'conflict_exhausted', attempts: 3 });
  assert.equal(commits, 3);
  assert.equal(original.items[0]?.quantity, 3);
});

test('LINE cart CAS rethrows unexpected commit errors', async () => {
  const expected = new Error('DATABASE_TIMEOUT');
  await assert.rejects(runLineCartCas({
    load: async () => ({ snapshot: null, payload: { items: [] } }),
    mutate: cartAddMutation,
    commit: async () => { throw expected; },
    sleep: async () => {},
  }), error => error === expected);
});

test('LINE cart CAS returns rejected mutations without committing', async () => {
  let commits = 0;
  const result = await runLineCartCas({
    load: async () => ({ snapshot: null, payload: { items: [] } }),
    mutate: () => ({ status: 'rejected' as const, result: 'stale-card' }),
    commit: async () => { commits += 1; return 'ok'; },
    sleep: async () => {},
  });

  assert.deepEqual(result, { status: 'rejected', result: 'stale-card', attempts: 1 });
  assert.equal(commits, 0);
});

test('LINE session unique-conflict classifier only accepts P2002', () => {
  assert.equal(isLineSessionUniqueConflict({ code: 'P2002' }), true);
  assert.equal(isLineSessionUniqueConflict({ code: 'P2025' }), false);
  assert.equal(isLineSessionUniqueConflict(null), false);
  assert.equal(isLineSessionUniqueConflict(new Error('P2002')), false);
});

test('KNOWN LIMITATION: same webhookEventId redelivered across processes is not deduplicated', {
  todo: 'durable idempotency is a separate follow-up task',
}, () => {});


test('adding the same weekly variant from another category keeps five-pack eligibility', () => {
  const category = mergedCartCategory('weekly', 'all');
  const summary = computeLineShopCartSummary([{
    productId: 'p1',
    title: '雞霸',
    variantId: 'v1',
    variantTitle: '單一規格',
    price: 165,
    quantity: 5,
    category,
  }]);

  assert.equal(category, 'weekly');
  assert.equal(summary.eligibleQuantity, 5);
  assert.equal(summary.discount, 80);
  assert.equal(summary.subtotal, 745);
  assert.equal(summary.total, 805);

  assert.equal(mergedCartCategory('all', 'five_pack'), 'five_pack');
  assert.equal(mergedCartCategory('five_pack', 'snacks'), 'five_pack');
  assert.equal(mergedCartCategory('toys', 'snacks'), 'snacks');
});


test('LINE shop shows how many promotional packs remain before discount', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{ productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '單一規格', price: 165, quantity: 3, category: 'weekly' }],
  }));
  assert.match(raw, /再選 2 包本週優惠商品/);
  assert.doesNotMatch(raw, /−NT\$/);
});

test('LINE shop cart reply keeps shipping and fee together with postback actions', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{
      productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '單一規格',
      price: 330, quantity: 1, imageUrl: 'https://example.test/chicken.jpg',
    }],
  }));
  assert.match(raw, /7-ELEVEN 取貨運費/);
  assert.match(raw, /NT\$60/);
  assert.match(raw, /應付總額/);
  assert.match(raw, /NT\$390/);
  assert.match(raw, /chicken\.jpg/);
  assert.match(raw, /jd=shop_cart_qty&variant=v&from=1&to=0&page=1/);
  assert.match(raw, /jd=shop_cart_qty&variant=v&from=1&to=2&page=1/);
  assert.match(raw, /再買 NT\$869/);
  assert.match(raw, /"type":"flex"/);
  assert.match(raw, /確認金額，繼續結帳/);
  assert.match(raw, /jd=shop_checkout/);
  assert.match(raw, /jd=shop_browse/);
  assert.match(raw, /jd=shop_support/);
  assert.doesNotMatch(raw, /"type":"message"/);
});

test('LINE shop cart shows variant and total quantity on desktop', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{
      productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g',
      price: 299, quantity: 2,
    }],
  }));
  assert.match(raw, /雞霸｜45g/);
  assert.match(raw, /"text":"2"/);
  assert.match(raw, /"width":"32px","height":"36px"/);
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

test('checkout revalidates variant availability and current Shopify price', () => {
  const draft = {
    items: [{ productId: 'p', title: '雞霸', variantId: 'v1', variantTitle: '45g', price: 299, quantity: 2 }],
  };
  const changed = revalidateLineShopDraft(draft, [{
    id: 'p', title: '雞霸', handle: 'jiba', productType: '零食', tags: [], imageUrl: null,
    variantId: 'v1', variantTitle: '45g', price: 330, available: true,
    variants: [{ id: 'v1', title: '45g', price: 330, available: true }],
  }]);
  assert.equal(changed.status, 'changed');
  assert.equal(changed.draft.items[0]?.price, 330);

  const unavailable = revalidateLineShopDraft(draft, [{
    id: 'p', title: '雞霸', handle: 'jiba', productType: '零食', tags: [], imageUrl: null,
    variantId: 'v1', variantTitle: '45g', price: 299, available: false,
    variants: [{ id: 'v1', title: '45g', price: 299, available: false }],
  }]);
  assert.equal(unavailable.status, 'unavailable');
  assert.deepEqual(unavailable.unavailableTitles, ['雞霸｜45g']);
});


test('catalog revalidation keeps five-pack discount and HQ totals after a price change', () => {
  const draft = {
    items: [{
      productId: 'p',
      title: '雞霸',
      variantId: 'v1',
      variantTitle: '45g',
      price: 165,
      quantity: 5,
      category: 'weekly' as const,
    }],
  };
  const changed = revalidateLineShopDraft(draft, [{
    id: 'p',
    title: '雞霸',
    handle: 'jiba',
    productType: '零食',
    tags: ['本週優惠'],
    imageUrl: null,
    variantId: 'v1',
    variantTitle: '45g',
    price: 170,
    available: true,
    variants: [{ id: 'v1', title: '45g', price: 170, available: true }],
  }]);

  assert.equal(changed.status, 'changed');
  assert.equal(changed.draft.items[0]?.category, 'weekly');

  const summary = computeLineShopCartSummary(changed.draft.items);
  assert.deepEqual(summary, {
    regularSubtotal: 850,
    eligibleQuantity: 5,
    discount: 85,
    subtotal: 765,
    shippingMode: '711',
    shippingFee: 60,
    shippingLabel: '7-ELEVEN 取貨',
    freeShippingGap: 434,
    total: 825,
  });

  const priced = priceLineShopOrderItems(changed.draft.items);
  assert.deepEqual(priced.map(({ unitPrice, subtotal }) => ({ unitPrice, subtotal })), [
    { unitPrice: 153, subtotal: 765 },
  ]);
  assert.equal(priced.reduce((sum, item) => sum + item.subtotal, 0), summary.subtotal);
});


test('a reopened LINE cart shows the saved checkout step and a persistent button', () => {
  const [message] = buildLineShopCartMessages({
    items: [{
      productId: 'p', title: '雞霸', variantId: 'v', variantTitle: '45g',
      price: 299, quantity: 2,
    }],
    recipientName: '陳小安',
    phone: '0900000000',
  }, 'ASK_DESTINATION');
  assert.equal(message.type, 'flex');
  const raw = JSON.stringify(message.type === 'flex' && message.contents);
  assert.match(raw, /繼續結帳/);
  assert.match(raw, /選 7-ELEVEN 取貨門市/);
  assert.match(raw, /應付總額/);
  assert.match(raw, /NT\$658/);
  assert.match(raw, /jd=shop_checkout/);
  assert.doesNotMatch(raw, /陳小安|0900000000/);
});

test('LINE cart paginates item controls while keeping the full cart total', () => {
  const items = Array.from({ length: 6 }, (_, index) => ({
    productId: 'p', title: `商品 #${index + 1}`, variantId: String(index + 1), variantTitle: '單一規格',
    price: 299, quantity: 1,
  }));
  const first = JSON.stringify(buildLineShopCartMessages({ items }));
  const last = JSON.stringify(buildLineShopCartMessages({ items }, undefined, 2));
  assert.doesNotMatch(first, /商品 #6/);
  assert.match(first, /jd=shop_cart&page=2/);
  assert.match(last, /商品 #6/);
  assert.match(last, /NT\$1,794/);
  assert.match(last, /已享宅配免運/);
});

test('a submitted LINE order only offers payment details and no quantity controls', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    orderId: 'confirmed-order',
    items: [{ productId: 'p', title: '雞霸', variantId: '1', variantTitle: '單一規格', price: 299, quantity: 1 }],
  }, 'ASK_LAST5'));
  assert.match(raw, /查看付款資訊/);
  assert.doesNotMatch(raw, /shop_cart_qty/);
});

test('LINE cart avoids repeating a variant already present in its title', () => {
  const raw = JSON.stringify(buildLineShopCartMessages({
    items: [{ productId: 'p', title: '濕紙巾 80 抽單包', variantId: '1', variantTitle: '80 抽單包', price: 49, quantity: 1 }],
  }));
  assert.match(raw, /"text":"濕紙巾 80 抽單包"/);
  assert.doesNotMatch(raw, /單包｜80/);
});

test('LINE payment instructions show the order, amount and configured account', () => {
  const text = lineShopPaymentText('LINE-TEST', 364, {
    bankName: '測試銀行', bankCode: '000', account: '000000123456', accountLast5: '23456',
  });
  assert.match(text, /訂單 LINE-TEST｜應付 NT\$364/);
  assert.match(text, /測試銀行（000）/);
  assert.match(text, /帳號：000000123456/);
  assert.match(text, /轉出帳號末 5 碼/);
});

test('LINE cart add uses the existing capture and explicit checkout recovery boundaries', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const thirtyMinutes = 30 * 60 * 1000;
  const oneDay = 24 * 60 * 60 * 1000;
  const decision = (flow: string, step: string, age: number) => lineCartAddSessionDecision(
    { flow, step, updatedAt: new Date(now.getTime() - age) }, now,
  );

  assert.equal(lineCartAddSessionDecision(null, now), 'fresh');
  assert.equal(decision('shop', 'CART', -1), 'keep_cart');
  assert.equal(decision('shop', 'CART', thirtyMinutes), 'keep_cart');
  assert.equal(decision('shop', 'CART', thirtyMinutes + 1), 'fresh');
  assert.equal(decision('register', 'phone', thirtyMinutes), 'active');
  assert.equal(decision('register', 'phone', thirtyMinutes + 1), 'fresh');
  assert.equal(decision('jiba_unbox', 'READY_TO_SHIP', thirtyMinutes), 'active');
  assert.equal(decision('jiba_unbox', 'READY_TO_SHIP', thirtyMinutes + 1), 'fresh');
  assert.equal(decision('jiba_unbox', 'CANCELLED', 0), 'fresh');
  for (const step of ['ASK_PHONE', 'CONFIRM_ORDER', 'PAUSED_ASK_DESTINATION']) {
    assert.equal(decision('shop', step, -1), 'active');
    assert.equal(decision('shop', step, oneDay), 'active');
    assert.equal(decision('shop', step, oneDay + 1), 'fresh');
  }
  for (const step of ['ASK_LAST5', 'PAUSED_ASK_LAST5']) {
    assert.equal(decision('shop', step, oneDay), 'verify_order');
    assert.equal(decision('shop', step, oneDay + 1), 'fresh');
  }
  assert.equal(decision('shop', 'LEGACY_UNKNOWN', oneDay + 1), 'unknown');
  assert.equal(decision('other-flow', 'CART', 0), 'unknown');
  assert.equal(decision('shop', 'CART', NaN), 'unknown');
});

test('cart add guard rejects a newly started checkout or registration after CAS conflict', async () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const outcome = await runLineCartCas({
    maxAttempts: 3,
    sleep: async () => {},
    load: async () => ({
      snapshot: { flow: 'shop', step: 'CART', updatedAt: now },
      payload: { items: [] },
    }),
    mutate: (payload, snapshot) => lineCartAddSessionDecision(snapshot, now) === 'keep_cart'
      ? { status: 'write', payload }
      : { status: 'rejected', result: 'protected' },
    commit: async () => 'ok',
  });
  assert.equal(outcome.status, 'committed');

  for (const [flow, step] of [
    ['register', 'phone'], ['jiba_unbox', 'ASK_PRODUCT'],
    ['shop', 'ASK_PHONE'], ['shop', 'PAUSED_CONFIRM_ORDER'],
  ]) {
    const active = { flow, step, updatedAt: now, payload: JSON.stringify({ checkoutKey: 'preserve' }) };
    let snapshot = { flow: 'shop', step: 'CART', updatedAt: now, payload: '{"items":[]}' };
    let commits = 0;
    const rejected = await runLineCartCas({
      sleep: async () => {},
      load: async () => ({ snapshot, payload: { items: [] } }),
      mutate: (payload, current) => lineCartAddSessionDecision(current, now) === 'active'
        ? { status: 'rejected', result: 'protected' }
        : { status: 'write', payload },
      commit: async () => {
        commits += 1;
        snapshot = active;
        return 'conflict';
      },
    });
    assert.deepEqual(rejected, { status: 'rejected', result: 'protected', attempts: 2 });
    assert.equal(commits, 1);
    assert.deepEqual(snapshot, active);
  }
});

const lwRegular = {
  id: 'lw-product', title: 'Lambwolf', handle: 'lw', productType: '玩具',
  tags: ['lambwolf-quote-20270102'], imageUrl: null, variantId: 'lw-variant',
  variantTitle: '單一規格', price: 490, available: true,
  variants: [{ id: 'lw-variant', title: '單一規格', price: 490, available: true }],
};
const lwPromo = { ...lwRegular, price: 439, fixedWeekly: true, preorderWeekly: true,
  variants: [{ ...lwRegular.variants[0], price: 439 }] };
const lwDraft: LineShopDraft = { items: [{
  productId: 'lw-product', title: 'Lambwolf', variantId: 'lw-variant',
  variantTitle: '單一規格', price: 439, quantity: 5, category: 'weekly',
  preorder: true, fixedWeekly: true,
}] };

test('expired Lambwolf offer returns to regular price and explicitly rechecks checkout', () => {
  const result = revalidateLineShopDraft({ ...lwDraft, orderId: 'old', checkoutKey: 'old' }, [lwRegular]);
  assert.equal(result.status, 'changed');
  assert.equal(result.draft.items[0].price, 490);
  assert.equal(result.draft.items[0].fixedWeekly, false);
  assert.equal(result.draft.items[0].preorder, true);
  assert.equal(result.draft.orderId, undefined);
  assert.equal(result.draft.checkoutKey, undefined);
  assert.equal(computeLineShopCartSummary(result.draft.items).discount, 0);
});

test('current Lambwolf fixed weekly price stays unchanged and cannot stack five-pack', () => {
  const result = revalidateLineShopDraft(lwDraft, [lwPromo], [lwPromo]);
  assert.equal(result.status, 'valid');
  assert.equal(result.draft.items[0].price, 439);
  assert.equal(computeLineShopCartSummary(result.draft.items).discount, 0);
});

test('regular Lambwolf cart receives current promo with explicit review and preorder flag', () => {
  const result = revalidateLineShopDraft({ items: [{ ...lwDraft.items[0], price: 490, preorder: undefined, fixedWeekly: false }] }, [lwPromo], [lwPromo]);
  assert.equal(result.status, 'changed');
  assert.equal(result.draft.items[0].price, 439);
  assert.equal(result.draft.items[0].preorder, true);
  assert.equal(result.draft.items[0].fixedWeekly, true);
});

test('unavailable preorder does not create an order and normal snacks retain five-pack', () => {
  assert.equal(revalidateLineShopDraft(lwDraft, []).status, 'unavailable');
  const summary = computeLineShopCartSummary([...lwDraft.items, {
    productId: 'food', title: '雞霸', variantId: 'food-v', variantTitle: '單一規格',
    price: 110, quantity: 5, category: 'five_pack',
  }]);
  assert.equal(summary.discount, 55);
  assert.equal(summary.subtotal, 439 * 5 + 495);
});

test('preorder cart rejects mismatched product identity even for identical variant ID', () => {
  assert.equal(revalidateLineShopDraft(lwDraft, [{ ...lwPromo, id: 'mismatched' }]).status, 'unavailable');
});
