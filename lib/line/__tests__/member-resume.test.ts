import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { RefillError } from '../../refill/errors';

type Session = { lineUserId: string; flow: string; step: string; payload: string; updatedAt: Date };
type Customer = {
  id: string; name: string; customerId: string; storeName: string | null;
  signupStore: string | null; storeId: string | null;
};

test('聊天與 LIFF 共用四個返回入口，補店與註冊不混用，不自動重送序號或扣點', async t => {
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
  const network = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const blank = { storeName: null, storeId: null, signupStore: null };
  const missing: Customer = { id: 'm', name: '合成會員', customerId: 'offline', ...blank };
  const store = { slug: 'active', name: '合成甲店' };
  const binding = { storeId: store.slug, signupStore: store.slug, storeName: store.name };
  const registered = { ...missing, ...binding };
  const sessions = new Map<string, Session>();
  const replies: string[] = [];
  let member: Customer | null = null;
  let badRead = false;
  let lostProfile = false;
  let configured = true;
  let writes = 0;
  let creates = 0;
  let credits = 0;
  const read = async () => {
    if (badRead) throw new Error('member lookup failed');
    return member;
  };
  const db = {
    customer: {
      findFirst: read,
      findUnique: async () => lostProfile ? null : read(),
      updateMany: async ({ where, data }: { where: unknown; data: typeof binding }) => {
        assert.deepEqual(where, { ...blank, id: 'm', lineUserId: current });
        assert.deepEqual(data, binding);
        assert.deepEqual(member, missing);
        writes++;
        member = registered;
        return { count: 1 };
      },
    },
    jarCode: { findMany: async () => [] },
    refillOrder: { findMany: async () => [] },
    lineChatSession: {
      findUnique: async () => sessions.get(current) ?? null,
      create: async ({ data }: { data: Session }) => {
        assert.equal(sessions.has(current), false);
        sessions.set(current, { ...data, updatedAt: new Date() });
      },
      updateMany: async ({ data }: { data: Partial<Session> }) => {
        sessions.set(current, { ...sessions.get(current)!, ...data, updatedAt: new Date() });
        return { count: 1 };
      },
      deleteMany: async () => sessions.delete(current),
    },
    $queryRaw: async () => (await read()) ? [{
      ...member, pointsBalance: 3, jarsDeposited: 2, availableCouponCount: 0, pendingPreorderCount: 0,
    }] : [],
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  const reply = async (_: string, messages: unknown) => replies.push(JSON.stringify(messages));
  substitute('@/lib/prisma', { prisma: db });
  substitute('@/lib/line/verify-id-token', { verifyLineIdToken: async () => ({ sub: current }) });
  substitute('@/lib/line/reply', { replyLineMessage: reply, replyLineText: reply });
  substitute('@/lib/line/club-switch', { showClubMenu: async () => true });
  substitute('@/lib/line/defer', { runAfterReply: () => undefined });
  substitute('@/lib/stores/signup-stores', {
    listSignupStores: async () => [store],
    isSignupStoreId: async (slug: string) => slug === store.slug,
    requireSignupStore: async (slug: string) => { assert.equal(slug, store.slug); return store; },
  });
  substitute('@/lib/line/campaigns/jiba-unbox/flow', {
    pauseJibaUnboxStoreConfirm: async () => undefined, isJibaUnboxSessionActive: async () => false,
  });
  substitute('@/lib/line/shop-checkout', {
    pauseLineShopForNavigation: async () => undefined, handleLineShopMessage: async () => false,
  });
  substitute('@/lib/customers/create-customer', {
    createLineCustomerRecord: async ({ signupStore }: { signupStore: string }) => {
      assert.equal(signupStore, store.slug);
      assert.equal(member, null);
      creates++;
      member = registered;
      return member;
    },
  });
  substitute('@/lib/line/liff-config', {
    getLiffUrlIfConfigured: (page: string) => configured ? 'https://liff.line.me/test-' + page : null,
    getMemberCenterLiffUrlIfConfigured: () => null,
  });
  substitute('@/lib/refill/service', {
    boundPreorderStore: async (customer: Customer) => {
      if (customer.storeName === '合成下架店') throw new RefillError('unavailable', 'STORE_NOT_READY');
      if (customer.storeName === '無法讀取') throw new Error('lookup error');
      return store;
    },
  });
  substitute('@/lib/jar-exchange/services', { ensureJarExchangeService: async () => undefined });
  substitute('@/lib/jar-exchange/redeem-code', { redeemJarCode: async () => { credits++; assert.fail('auto-credit'); } });
  substitute('@/lib/jar-exchange/stats', {
    getJarExchangeStatsForCustomer: async () => ({ pointsBalance: 3, codesRedeemed: 2 }),
  });
  substitute('@/lib/coupons/service', { listCouponsForCustomer: async () => ({ available: [] }) });
  const { handleLineWebhookEvent } = load('../handle-event') as typeof import('../handle-event');
  let current = 'initial';
  const send = async (input: string, type = 'user') => {
    const source = { type, userId: current };
    replies.length = 0;
    await handleLineWebhookEvent(input.startsWith('jd=')
      ? { type: 'postback', source, replyToken: 'offline', postback: { data: input } }
      : { type: 'message', source, replyToken: 'offline', message: { type: 'text', id: 'offline', text: input } });
    assert.equal(replies.length, 1, input);
    assert.doesNotMatch(replies[0], /87654321|BAD/);
    return replies[0];
  };
  const destinations = [
    ['profile', '會員中心', 'jd=fm_card', '會員', 'return=%2Fliff%2Frefill%3Fview%3Dprofile', /我的會員.*合成會員/],
    ['refill', '我要換罐', 'jd=jar_start', '預購', 'return=%2Fliff%2Frefill', /開始換罐.*線上預購換罐/],
    ['enter_code', '輸入序號', 'jd=jar_enter', '序號', 'next=enter_code', /罐底 8 碼/],
    ['savings', '點數折價券', 'jd=cp_points', '點數', 'next=savings', /目前點數：3.*再集 7 點/],
  ] as const;
  for (const [intent, text, action, keyword, query, expected] of destinations) {
    await t.test(intent + ' 初次註冊、補店、舊按鈕、讀取失敗', async () => {
      current = intent;
      const fallback = 'jd=jar_reg&next=' + intent;
      member = null;
      const guest = await send(text);
      assert.equal(await send(action), guest);
      assert.ok(guest.includes('test-register?' + query));
      assert.ok(guest.includes(fallback));
      if (intent === 'enter_code') assert.equal(await send('87654321'), guest);
      assert.match(await send(fallback), /暱稱/);
      const before = creates;
      for (const input of ['合成會員', '0900000000', 'jd=store&c=active', '小狗狗', 'jd=sp&c=dog']) await send(input);
      assert.match(await send('jd=reg_ok'), expected);
      await send('jd=reg_ok');
      assert.equal(creates, before + 1);
      assert.equal(sessions.has(current), false);
      member = missing;
      const prompt = await send(action);
      assert.equal(await send(text), prompt);
      assert.match(prompt, /補上合作店家/);
      assert.ok(prompt.includes('test-register?' + query));
      assert.ok(prompt.includes(fallback));
      if (intent === 'enter_code') assert.equal(await send('87654321'), prompt);
      configured = false;
      const chatOnly = await send(action);
      assert.doesNotMatch(chatOnly, /https:\/\/liff.line.me/);
      assert.ok(chatOnly.includes(fallback));
      const picker = await send('聊天補登 ' + keyword);
      assert.match(picker, /選合作店/);
      const pick = picker.match(/jd=store&c=active&pick=[\w-]+/)?.[0];
      assert.ok(pick);
      assert.doesNotMatch(sessions.get(current)!.payload, /87654321/);
      const baseline = writes;
      assert.equal(await send('jd=store&c=active'), picker);
      assert.equal(await send('jd=reg_ok'), picker);
      assert.equal(writes, baseline);
      configured = true;
      const done = await send(pick);
      assert.match(done, /已補上合作店家/);
      assert.match(done, expected);
      assert.equal(sessions.has(current), false);
      await send(pick);
      assert.equal(writes, baseline + 1);
      assert.equal(creates, before + 1);
      assert.match(await send(fallback), expected);
      badRead = true;
      for (const input of [text, action, fallback]) {
        const retry = await send(input);
        assert.match(retry, /重新查詢/);
        assert.doesNotMatch(retry, /註冊|開戶|補上|暱稱/);
      }
      badRead = false;
    });
  }
  await t.test('舊店名、停用店、跨次點擊及補店期間已有綁定不得被覆寫', async () => {
    current = 'old';
    const before = writes;
    member = { ...missing, storeName: '合成下架店' };
    assert.match(await send('87654321'), /核對/);
    assert.match(await send('換罐計畫'), /聯絡匠寵/);
    assert.doesNotMatch(await send('點數折價券'), /補上合作店家/);
    assert.match(await send('聊天補登 會員'), /合成下架店/);
    member = { ...registered, storeName: '合成下架店' };
    assert.match(await send('jd=fm_refill'), /聯絡匠寵/);
    assert.match(await send('會員中心'), /目前點數：3/);
    member = { ...registered, storeName: '無法讀取' };
    assert.match(await send('jd=jar_start'), /重新查詢/);
    member = missing;
    assert.match(await send('聊天補登 序號', 'group'), /一對一/);
    assert.equal(sessions.has(current), false);
    assert.match(await send('jd=cp_groom_ok&rev=BAD'), /補上合作店家/);
    await send('jd=jar_reg&next=enter&code=87654321');
    const picker = await send('jd=jar_reg&next=refill');
    const pick = picker.match(/jd=store&c=active&pick=[\w-]+/)?.[0];
    assert.ok(pick);
    member = { ...registered, storeName: '合成下架店' };
    assert.match(await send(pick), /保留原本的資料.*聯絡匠寵/);
    assert.equal(writes, before);
  });
  await t.test('會員中心分辨缺店、僅存店名與下架，第二次讀取失敗不當訪客', async () => {
    const { getLineMemberDashboard } = load('../liff-customer') as typeof import('../liff-customer');
    current = 'dashboard';
    for (const [customer, bound, referenceOnly, unavailable] of [
      [missing, false, false, false],
      [{ ...missing, storeName: '保留原店' }, true, true, true],
      [registered, true, false, false],
      [{ ...registered, storeName: '合成下架店' }, true, false, true],
    ] as const) {
      member = customer;
      const card = await getLineMemberDashboard('offline');
      assert.equal(card.registered, true);
      assert.equal(card.hasStoreBinding, bound);
      assert.equal(card.storeReferenceOnly, referenceOnly);
      assert.equal(card.storeUnavailable, unavailable);
      assert.equal(card.pointsBalance, 3);
      assert.equal(card.storeName, customer.storeName);
    }
    lostProfile = true;
    await assert.rejects(getLineMemberDashboard('offline'), /稍後再試/);
    lostProfile = false;
  });
  await t.test('過期註冊表單再次送出不覆寫已有會員與店家', async () => {
    const { registerOrUpdateLineCustomer } = load('../liff-customer') as typeof import('../liff-customer');
    current = 'stale-form';
    const existing = { ...registered, storeName: '保留原店' };
    member = existing;
    const result = await registerOrUpdateLineCustomer({
      registerOnly: true, idToken: 'offline', name: '舊表單', signupStore: 'different',
      petSpecies: 'dog', petSpeciesOther: null, petName: '另一隻',
      petAgeYears: null, petBirthday: null, petBreed: null,
    });
    assert.equal(result.isNew, false);
    assert.equal(result.customerId, existing.id);
    assert.deepEqual(member, existing);
    assert.equal(writes, 4);
    assert.equal(creates, 4);
  });
  assert.equal(credits, 0);
  assert.equal(network.mock.callCount(), 0);
});
