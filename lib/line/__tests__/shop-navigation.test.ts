import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

type Session = { lineUserId: string; flow: string; step: string; payload: string; updatedAt: Date };
type SessionWrite = { where: Partial<Session>; data: Partial<Session> };
const hour = 3600_000;

test('LINE navigation preserves the existing cart, owner, checkout step and separate clocks', async t => {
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
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const sessions = new Map<string, Session>();
  const row = (id: string) => sessions.get(id)!;
  const draft = (id: string) => JSON.parse(row(id).payload);
  const items = (id: string) => draft(id).items.map((i: { title: string }) => i.title);
  const item = (variantId: string, title: string, price = 1200) => ({
    id: 'product-' + variantId, productId: 'product-' + variantId, variantId, title, price, variantTitle: '大包', quantity: 1, available: true,
  });
  const a = item('1', '商品A');
  const b = item('2', '商品B', 120);
  const c = item('3', '商品C', 1198);
  const d = item('4', '商品D', 1);
  const products = [a, b, c, d];
  const order = {
    id: 'submitted', orderNumber: 'LINE-123', source: 'line', externalStore: 'line-chat',
    status: 'draft', paymentStatus: 'unpaid', total: 1200, note: '',
    lineShopPayment: { lineUserId: 'submitted', status: 'transfer', amount: 1200 },
  };
  const seed = (id: string, age = 0, step = 'ASK_PHONE') => sessions.set(id, {
    lineUserId: id, flow: 'shop', step, updatedAt: new Date(Date.now() - age),
    payload: JSON.stringify({ items: [a], shippingMode: 'home', recipientName: '原收件人' }),
  });
  const match = (where: Partial<Session>) => {
    const session = row(where.lineUserId!);
    return session && Object.keys(where).every(key => {
      const field = key as keyof Session;
      return String(session[field]) === String(where[field]);
    });
  };
  substitute('@/lib/prisma', { prisma: {
    productPriceTier: { findMany: async () => products.map(p => ({ shopifyVariantId: p.variantId })) },
    order: {
      findUnique: async ({ where }: { where: { orderNumber: string } }) =>
        where.orderNumber === order.orderNumber ? { ...order } : null,
      updateMany: async ({ data }: { data: { note: string } }) => {
        assert.deepEqual(Object.keys(data), ['note']);
        order.note = data.note;
        return { count: 1 };
      },
    },
    lineShopPayment: {
      updateMany: async () => ({ count: 0 }), // already in transfer mode
      findFirst: async ({ where }: { where: { id: string; lineUserId: string; orderId: string; status: string } }) =>
        where.id === 'payment' && where.lineUserId === 'submitted' && where.orderId === order.id &&
        where.status === 'transfer' ? { id: where.id } : null,
    },
    lineChatSession: {
      findUnique: async ({ where }: SessionWrite) => row(where.lineUserId!) ?? null,
      updateMany: async ({ where, data }: SessionWrite) => {
        if (!match(where)) return { count: 0 };
        sessions.set(where.lineUserId!, { ...row(where.lineUserId!), updatedAt: new Date(), ...data });
        return { count: 1 };
      },
      upsert: async ({ create }: { create: Session }) => {
        sessions.set(create.lineUserId, { ...create, updatedAt: new Date() });
      },
      deleteMany: async ({ where }: SessionWrite) => {
        return { count: Number(match(where) && sessions.delete(where.lineUserId!)) };
      },
    },
    $executeRaw: async (sql: TemplateStringsArray, id: string) => {
      assert.match(sql.join(''), /UPDATE "LineChatSession" SET "step" = 'PAUSED_' \|\| "step"/);
      assert.match(sql.join(''), /WHERE "lineUserId" = .* AND "flow" = 'shop'/);
      const session = row(id);
      if (session?.flow === 'shop' && sql.join('').includes(`'${session.step}'`)) {
        sessions.set(id, { ...session, step: 'PAUSED_' + session.step });
        return 1;
      }
      return 0;
    },
  } });
  let reply = '';
  const respond = async (_: string, value: unknown) => { reply = JSON.stringify(value); };
  substitute('@/lib/line/reply', { replyLineMessage: respond, replyLineText: respond });
  substitute('@/lib/line/reply-menu', { replyMenuHub: respond });
  const guest = { state: 'guest', customer: null, storeId: null, storeName: null };
  substitute('@/lib/line/member-context', {
    resolveLineMemberContext: async () => guest,
    readLinePointsCard: async () => ({ member: guest, pointsBalance: 0, storePointsBalance: 0, jarsDeposited: 0 }),
  });
  substitute('@/lib/line/bind-customer', { findCustomerByLineUserId: async () => null });
  substitute('@/lib/line/campaigns/jiba-unbox/flow', {
    pauseJibaUnboxStoreConfirm: async () => {}, isJibaUnboxSessionActive: async () => false,
  });
  substitute('@/lib/line/shop-catalog', {
    findLineShopProduct: async (id: string) => products.find(p => p.variantId === id), listLineShopListing: async () => [],
    listLineShopProducts: async () => products, selectLineShopVariant: (item: unknown) => item,
  });
  substitute('@/lib/campaigns/jiba-two-piece/transfer-env', { requireJibaTransferAccount: () =>
    ({ bankName: '模擬銀行', bankCode: '000', account: 'synthetic' }) });
  substitute('@/lib/line/shop-card-payment-service', { acceptsLineShopCardPayments: () => false });
  substitute('@/lib/line/comic-menu', { buildJarLiffCtaMessages: () => [{ type: 'text', text: '換罐計畫' }] });
  substitute('@/lib/line/refill-intro-flex', { buildJarIntroMessages: async () => [] });
  substitute('@/lib/line/flex-hubs', {
    buildRegisterGateMessages: () => [{ type: 'text', text: '註冊' }],
    buildJarExplainTopicMessages: async () => [{ type: 'text', text: '介紹' }],
    buildPartnerApplyMessages: () => [{ type: 'text', text: '合作' }],
  });
  const { handleLineWebhookEvent } = load('../handle-event') as typeof import('../handle-event');
  const chat = load('../chat-session') as typeof import('../chat-session');
  const send = async (id: string, input: string, type = 'user') => {
    const source = { type, userId: id };
    reply = '';
    await handleLineWebhookEvent(input.startsWith('jd=')
      ? { type: 'postback', source, replyToken: 'local', postback: { data: input } }
      : { type: 'message', source, replyToken: 'local', message: { id: 'local', type: 'text', text: input } });
    return reply;
  };

  for (const entry of [
    '線上購物', '換罐計畫', '會員中心', '輸入序號', '點數折價券', '申請合作',
    '回家', '一起野放', '漂亮一下', '我的會員', '查看我的點數', '人工客服',
    'jd=shop_home', 'jd=hub_home', 'jd=hub_jar', 'jd=jar_member', 'jd=jar_enter',
    'jd=cp_points', 'jd=partner_support', 'jd=shop_support', 'jd=fm_bind', 'jd=fm_events',
    'jd=fm_shop', 'jd=fm_refill', 'jd=shop_browse', 'jd=hub_chaos', 'jd=activity', 'jd=unbox', 'jd=contact',
  ]) {
    const id = 'guest-' + entry;
    seed(id);
    const origin = row(id).updatedAt.getTime();
    assert.ok(await send(id, entry), entry);
    assert.equal(row(id).step, 'PAUSED_ASK_PHONE', entry);
    assert.equal(await send(id, '0900000000'), '', entry);
    assert.equal(draft(id).phone, undefined);
    assert.match(await send(id, '購物車'), /商品A/);
    assert.equal(row(id).updatedAt.getTime(), origin, entry);
    assert.match(await send(id, '繼續結帳'), /收件人手機/);
    assert.equal(draft(id).recipientName, '原收件人');
    assert.equal(row(id).step, 'ASK_PHONE');
  }
  assert.doesNotMatch(await send('another-user', '購物車'), /商品A/);

  seed('register', hour);
  const origin = row('register').updatedAt.getTime();
  await send('register', '加入會員');
  assert.equal(row('register').flow, 'register');
  await send('register', '註冊暱稱');
  assert.equal(row('register').step, 'phone');
  assert.equal(await chat.upsertJibaLineChatSessionIfIdle('register', 'WAITING', {}), null);
  assert.doesNotMatch(JSON.stringify(chat.parseRegisterDraft(row('register').payload)), /原收件人|商品A/);
  await send('register', '取消');
  assert.equal(row('register').updatedAt.getTime(), origin);
  assert.equal(row('register').step, 'PAUSED_ASK_PHONE');
  assert.deepEqual(items('register'), ['商品A']);
  assert.doesNotMatch(row('register').payload, /註冊暱稱/);
  await send('register', '加入會員');
  assert.match(await send('register', '購物車'), /商品A/);
  assert.match(await send('register', 'jd=shop_checkout'), /收件人手機/);

  seed('unbox');
  assert.equal(await chat.upsertJibaLineChatSessionIfIdle('unbox', 'WAITING', {}), null);
  await send('unbox', 'jd=shop_support');
  assert.equal(await chat.upsertJibaLineChatSessionIfIdle('unbox', 'WAITING', { phase: '等待' }), null);
  assert.equal(row('unbox').flow, 'support');
  assert.match(await send('unbox', '結束留言'), /商品A/);
  await chat.upsertJibaLineChatSessionIfIdle('unbox', 'WAITING', { phase: '等待' });
  assert.equal(row('unbox').flow, 'jiba_unbox');
  await chat.clearLineChatSession('unbox');
  assert.deepEqual(items('unbox'), ['商品A']);
  assert.equal(row('unbox').step, 'PAUSED_ASK_PHONE');
  assert.doesNotMatch(row('unbox').payload, /等待/);

  // Staff mode must precede all field and payment parsers, even exact commands.
  for (const entry of ['申請合作', 'jd=partner_support', '人工客服', 'jd=fm_line_orders&help=1']) {
    const id = 'service-' + entry;
    seed(id);
    const started = row(id).updatedAt.getTime();
    await send(id, '加入會員');
    await send(id, '原暱稱');
    assert.equal(row(id).step, 'phone');
    await send(id, entry);
    assert.equal(row(id).flow, 'support');
    const before = row(id).payload;
    assert.equal(await send(id, '合成商行、新北、測試員、0900000000、寄賣'), '');
    assert.equal(await send(id, '0987654321'), '');
    assert.match(await send(id, '店家電話 23456789'), /客服留言/);
    assert.match(await send(id, 'LINE-123 末五碼 00234'), /客服留言/);
    assert.equal(row(id).payload, before);
    assert.match(await send(id, 'jd=staff_done'), /手機/);
    assert.equal(row(id).step, 'phone');
    assert.equal(chat.parseRegisterDraft(row(id).payload).name, '原暱稱');
    assert.match(await send(id, '購物車'), /商品A/);
    assert.equal(row(id).updatedAt.getTime(), started);
  }
  seed('expired-register');
  await send('expired-register', '加入會員');
  await send('expired-register', '客服');
  const paused = JSON.parse(row('expired-register').payload);
  paused.signup.updatedMs -= hour;
  row('expired-register').payload = JSON.stringify(paused);
  assert.match(await send('expired-register', '結束留言'), /商品A/);
  assert.equal(row('expired-register').flow, 'shop');
  for (const input of ['人工客服', 'jd=shop_support', '申請合作', 'jd=partner_support', 'jd=fm_signup_note', '結束留言']) {
    assert.match(await send('private', input, 'group'), /一對一/);
    assert.equal(sessions.has('private'), false);
  }
  seed('submitted', 0, 'ASK_LAST5');
  await send('submitted', 'jd=shop_support');
  assert.match(await send('submitted', 'LINE-123 末五碼 00234'), /客服留言/);
  assert.equal(await send('submitted', '00234'), '');
  assert.equal(order.note, '');
  assert.equal(row('submitted').flow, 'support');
  await send('submitted', '結束留言');
  sessions.delete('submitted');

  seed('shipping', 0, 'CONFIRM_ORDER');
  row('shipping').payload = JSON.stringify({ ...draft('shipping'),
    addressOrStore: '舊宅配地址', phone: '0900000000',
  });
  await send('shipping', 'jd=shop_add&variant=2');
  assert.equal(row('shipping').step, 'PAUSED_CONFIRM_ORDER');
  assert.equal(draft('shipping').addressOrStore, '舊宅配地址');
  await send('shipping', 'jd=shop_cart_qty&variant=1&from=1&to=0');
  assert.equal(row('shipping').step, 'PAUSED_ASK_DESTINATION');
  assert.equal(draft('shipping').addressOrStore, undefined);
  assert.equal(draft('shipping').phone, '0900000000');
  assert.match(await send('shipping', '繼續結帳'), /請提供 7-ELEVEN 門市名稱/);
  await send('shipping', 'jd=shop_cart_qty&variant=2&from=1&to=0');
  assert.deepEqual(draft('shipping'), { items: [] });

  seed('stale', 31 * 60_000);
  await send('stale', '0900000000');
  assert.equal(draft('stale').phone, undefined);
  assert.match(await send('stale', '購物車'), /商品A/);
  assert.match(await send('stale', 'jd=shop_add&variant=2'), /商品B/);
  assert.deepEqual(items('stale'), ['商品A', '商品B']);
  assert.match(await send('stale', '繼續結帳'), /收件人手機/);

  seed('boundary', 24 * hour - 60_000, 'CART');
  await send('boundary', 'jd=shop_add&variant=2');
  assert.deepEqual(items('boundary'), ['商品A', '商品B']);
  seed('overdue', 25 * hour);
  assert.match(await send('overdue', 'jd=shop_checkout'), /24 小時/);
  assert.deepEqual(draft('overdue'), { items: [] });
  seed('expired', 25 * hour);
  await send('expired', '加入會員');
  assert.doesNotMatch(row('expired').payload, /原收件人|商品A/);
  assert.match(await send('expired', '購物車'), /24 小時/);
  assert.match(await send('expired', '繼續結帳'), /24 小時/);
  assert.match(await send('expired', 'jd=shop_add&variant=2'), /24 小時/);
  assert.deepEqual(items('expired'), ['商品B']);
  assert.equal(draft('expired').recipientName, undefined);

  await t.test('姓名、手機、地址、門市和修改欄位均可離開，取消只清收件草稿', async () => {
    for (const [step, mode, edit] of [
      ['ASK_NAME', 'home'], ['ASK_PHONE', 'home'], ['ASK_DESTINATION', 'home'],
      ['ASK_DESTINATION', '711'], ['ASK_NAME', 'home', 'name'], ['CONFIRM_ORDER', 'home'],
    ]) {
      const id = 'leave-' + step + mode + edit;
      seed(id, 0, step);
      const basket = mode === 'home' ? [a] : [c];
      const previousTransfer = { orderId: 'previous', orderNumber: 'LINE-12', amount: 1200 };
      row(id).payload = JSON.stringify({
        items: basket, previousTransfer, shippingMode: mode, editingCheckoutField: edit,
        recipientName: step !== 'ASK_NAME' || edit ? '原收件人' : undefined,
        phone: edit || !['ASK_NAME', 'ASK_PHONE'].includes(step) ? '0900000000' : undefined,
        addressOrStore: edit || step === 'CONFIRM_ORDER' ? '台北市中山路1號' : undefined,
      });
      const original = row(id).payload;
      assert.match(await send(id, '回購物車'), /匠寵購物車/);
      assert.equal(row(id).step, 'PAUSED_' + step);
      assert.equal(row(id).payload, original);
      const actions = await send(id, '繼續結帳');
      assert.match(actions, /"text":"回購物車"/);
      assert.match(actions, /"text":"取消結帳"/);
      assert.equal(row(id).step, step);
      assert.match(await send(id, '取消結帳'), /已取消.*結帳/);
      assert.deepEqual(draft(id), { items: basket, previousTransfer });
      assert.equal(row(id).step, 'CART');
      await send(id, '取消結帳');
      assert.deepEqual(draft(id), { items: basket, previousTransfer });
    }
  });

  await t.test('同一份收件資料修改單一欄位，來回跨過 1199 元只重問配送資料', async () => {
    const id = 'threshold';
    await send(id, 'jd=shop_add&variant=3');
    assert.match(await send(id, '繼續結帳'), /7-ELEVEN.*NT\$60.*NT\$1,258/);
    await send(id, '陳小安 0900000000');
    assert.match(await send(id, '合成門市 001234'), /確認取貨資料/);
    const details = draft(id);
    assert.match(await send(id, '修改收件資料'), /改姓名.*改手機.*改取貨資料/);
    assert.deepEqual(draft(id), details);
    await send(id, '改手機');
    assert.match(await send(id, '0911111111'), /陳小安.*111.*合成門市/);
    await send(id, '改姓名');
    await send(id, '返回訂單確認');
    assert.deepEqual(draft(id), { ...details, phone: '0911111111' });
    await send(id, '改取貨資料');
    await send(id, '回購物車');
    await send(id, 'jd=shop_add&variant=4');
    assert.equal(draft(id).storeId, undefined);
    assert.equal(draft(id).addressOrStore, undefined);
    assert.equal(draft(id).editingCheckoutField, undefined);
    assert.match(await send(id, '繼續結帳'), /宅配免運.*NT\$1,199.*請提供宅配地址/);
    assert.match(await send(id, '台中市中區模擬路1號'), /台中市.*運費 NT\$0.*NT\$1,199/);
    await send(id, 'jd=shop_cart');
    await send(id, 'jd=shop_cart_qty&variant=4&from=1&to=0');
    assert.equal(draft(id).addressOrStore, undefined);
    assert.match(await send(id, 'jd=shop_checkout'), /7-ELEVEN.*NT\$60.*NT\$1,258.*請提供 7-ELEVEN/);
    assert.match(await send(id, '另一門市 000987'), /另一門市.*000987.*NT\$1,258/);
    assert.equal(draft(id).recipientName, '陳小安');
    assert.equal(draft(id).phone, '0911111111');
  });

  await t.test('末五碼階段離開或取消結帳都保留訂單，重開原付款入口才能再回報', async () => {
    const id = 'submitted';
    seed(id, 0, 'ASK_LAST5');
    row(id).payload = JSON.stringify({ ...draft(id), orderId: order.id, orderNumber: order.orderNumber });
    const original = row(id).payload;
    for (const input of ['回購物車', '取消結帳', 'jd=shop_cart']) {
      const cart = await send(id, input);
      assert.match(cart, /查看付款資訊/);
      if (input === '取消結帳') assert.match(cart, /未取消|不會取消/);
      assert.doesNotMatch(cart, /shop_cart_qty|模擬銀行/);
      assert.equal(row(id).step, 'PAUSED_ASK_LAST5');
      await send(id, '12345');
      assert.equal(order.note, '');
      assert.equal(row(id).payload, original);
      assert.match(await send(id, 'jd=shop_pay_transfer&id=other'), /重新開啟付款方式/);
      assert.equal(row(id).step, 'PAUSED_ASK_LAST5');
      const pay = await send(id, input === 'jd=shop_cart' ? 'jd=shop_pay_transfer&id=payment' : '查看付款資訊');
      assert.equal(row(id).step, 'ASK_LAST5');
      assert.match(pay, /模擬銀行.*回購物車/);
    }
    assert.match(await send(id, '00123'), /待人工核帳/);
    assert.match(order.note, /末五碼：00123/);
    assert.match(await send(id, '取消結帳'), /已收到末五碼/);
    assert.equal(order.status, 'draft');
  });
});
