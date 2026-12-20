import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { LINE_RICH_MENU_AREAS } from '../rich-menu-config';

test('six entries, tabs and retired buttons reach current LINE replies without starting transactions', async t => {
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
  const start = Date.parse('2026-12-27T06:00:00Z');
  let now = start - 1;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const replies: string[] = [];
  const respond = async (_: string, value: unknown) => replies.push(JSON.stringify(value));
  let lookups = 0;
  substitute('@/lib/prisma', { prisma: {
    jarCode: { findMany: async () => [] },
    lineChatSession: { findUnique: async () => null, create: async () => ({}) },
    order: { findMany: async ({ where }: { where: { lineShopPayment: { lineUserId: string } } }) => {
      assert.equal(where.lineShopPayment.lineUserId, 'orders');
      lookups++;
      return [{ orderNumber: 'LINE-123', total: 345, status: 'confirmed', paymentStatus: 'paid',
        orderedAt: new Date('2026-01-01'), shipments: [] }];
    } },
  } });
  substitute('@/lib/line/reply', { replyLineMessage: respond, replyLineText: respond });
  substitute('@/lib/line/menu-throttle', { shouldSendMenu: async () => false });
  substitute('@/lib/line/club-switch', { showClubMenu: async () => true });
  substitute('@/lib/line/campaigns/jiba-unbox/flow', {
    handleJibaUnboxPostback: async () => respond('', 'ongoing service'),
  });
  const memberUrl = 'https://liff.line.me/test?view=profile';
  let liff = true;
  substitute('@/lib/line/liff-config', {
    getLiffUrlIfConfigured: (page: string) => liff ? 'https://liff.line.me/test-' + page : null,
    getMemberCenterLiffUrlIfConfigured: () => liff ? memberUrl : null,
  });
  const customer = { id: 'm', customerId: 'offline', name: '合成會員', storeId: 's', storeName: '合成店' };
  const resolve = async (id: string) => {
    if (id === 'guest') return { state: 'guest', customer: null };
    if (id === 'missing') return { state: 'member_missing_store', customer: { ...customer, storeId: null, storeName: null } };
    return { state: 'member_ready', lineUserId: id, customer, storeId: customer.storeId, storeName: customer.storeName };
  };
  substitute('@/lib/refill/service', { boundPreorderStore: async () => ({}) });
  substitute('@/lib/line/member-context', {
    resolveLineMemberContext: resolve,
    readLinePointsCard: async (id: string) => ({
      member: await resolve(id), pointsBalance: 3, storePointsBalance: 3, jarsDeposited: 3, availableCouponCount: 2, pendingPreorderCount: 1,
    }),
  });
  substitute('@/lib/jar-exchange/stats', {
    getJarExchangeStatsForCustomer: async () => ({ pointsBalance: 3, storePointsBalance: 3, codesRedeemed: 3 }),
  });
  substitute('@/lib/coupons/service', {
    listCouponsForCustomer: async (_: string, options: unknown) => {
      assert.deepEqual(options, { readOnly: true });
      return { available: [] };
    },
  });
  let keepService = false;
  const { buildShopHomeMessages } = load('../shop-flex') as typeof import('../shop-flex');
  substitute('@/lib/line/shop-checkout', {
    pauseLineShopForNavigation: async (_: string, preserve = false) => { keepService = preserve; },
    getLineShopCartMessages: async (_: string, resumable: boolean) => {
      assert.equal(resumable, true);
      return [{ type: 'text', text: '保留購物車' }];
    },
    currentShopHomeMessages: async () => buildShopHomeMessages(false),
    handleLineShopMessage: async () => false,
  });
  const { handleLineWebhookEvent } = load('../handle-event') as typeof import('../handle-event');
  const send = async (input: string, userId = 'member', type = 'user') => {
    const source = { type, userId };
    replies.length = 0;
    keepService = false;
    await handleLineWebhookEvent(input.startsWith('jd=')
      ? { type: 'postback', source, replyToken: 'local', postback: { data: input } }
      : { type: 'message', source, replyToken: 'local', message: { id: 'local', type: 'text', text: input } });
    assert.equal(replies.length, 1, input);
    return replies[0];
  };

  await t.test('六格、分頁與直接輸入皆可到達，購物不受活動期限影響', async () => {
    const cases = [
      [/保留購物車.*匠寵線上購物.*jd=shop_category/, 'jd=fm_shop', '逛匠寵', '預約美容', '漂亮一下'],
      [/test-refill/, 'jd=fm_refill', '換罐與服務', 'jd=hub_jar&storeId=OLD'],
      [/合成會員.*合成店.*我的訂單/, 'jd=fm_card', '我的會員卡', 'jd=fm_club', 'jd=jar_member'],
      [/罐底 8 碼/, 'jd=jar_enter', '输入序号'],
      [/再集 7 點/, 'jd=cp_points', '查看我的點數'],
      [/申請合作.*聯絡人/, '合作申請'],
    ] as const;
    for (const [i, [expected, ...aliases]] of cases.entries()) {
      const { action } = LINE_RICH_MENU_AREAS[i];
      assert.equal(action.type, 'message');
      const reply = await send(action.text, 'entry' + i);
      assert.match(reply, expected);
      for (const alias of aliases) assert.equal(await send(alias, 'entry' + i), reply, alias);
    }
    for (now of [start - 1, start, start + 1]) {
      const shop = await send('jd=fm_shop&variant=OLD');
      assert.equal(shop, await send('線上購物'));
      assert.doesNotMatch(shop, /OLD|活動報名|docs.google.com/);
      assert.equal(await send('我的活動'), await send('jd=fm_events'));
      const signup = await send('活動報名');
      assert.equal(signup, await send('jd=fm_signup'));
      if (now < start) assert.match(signup, /docs.google.com/);
      else {
        assert.match(signup, /報名已結束/);
        assert.match(await send('12/27 活動報名＋測試'), /報名已結束/);
      }
    }
  });

  await t.test('舊入口只回目前選單，冷卻中仍可操作，不重跑交易或取消既有服務', async () => {
    const home = await send('主選單', 'old');
    assert.match(home, /線上購物.*換罐.*會員中心.*輸入序號.*點數折價券.*申請合作/);
    for (const alias of ['回家', '一起野放', '開箱', '活動中心', '嗷嗚計劃', 'jd=activity', 'jd=unbox',
      'jd=hub_home', 'jd=hub_legacy', 'jd=wild_story', 'jd=chaos_events', 'jd=contact']) {
      const input = alias.startsWith('jd=') ? alias + '&storeId=OLD&variant=OLD&i=OLD' : alias;
      assert.equal(await send(input, 'old'), home, alias);
      assert.equal(keepService, true);
    }
    for (const input of ['jd=shop_add&jd=hub_home&variant=OLD', 'jd=hub_jar&jd=shop_pay_transfer&id=OLD']) {
      assert.match(await send(input, 'old'), /請重新選擇功能/);
    }
    assert.match(await send('jd=jiba_xfer', 'old'), /ongoing service/);
  });

  await t.test('會員分頁與文字會依身分提供註冊或補店，既有會員不重填', async () => {
    for (const id of ['guest', 'missing', 'full']) {
      const profile = await send('會員中心', id);
      assert.equal(await send('jd=fm_card', id), profile);
      if (id === 'guest') assert.match(profile, /先幫毛孩開戶.*jd=fm_bind/);
      if (id === 'missing') assert.match(profile, /補上合作店家/);
      if (id === 'full') assert.doesNotMatch(profile, /補上合作店家|先幫毛孩開戶/);
      assert.equal(await send('我要換罐', id), await send('jd=jar_start', id));
    }
    for (const input of ['會員中心', 'jd=fm_card', '點數', '查看我的點數', 'jd=cp_points']) {
      const card = await send(input, 'summary');
      assert.match(card, /目前點數.{0,6}3/);
      assert.match(card, /可用折價券.{0,6}2 張/);
    }
    for (const input of ['我的優惠券', '換罐紀錄', 'jd=jar_history', '我的會員卡', 'jd=fm_card', '逛匠寵', 'jd=fm_shop']) {
      assert.match(await send(input, 'group', 'group'), /一對一/);
    }
  });

  await t.test('官網、LINE 與換罐各有查詢入口，換罐紀錄不觸發兌換', async () => {
    const chooser = await send('我的訂單', 'orders');
    assert.ok(chooser.includes(memberUrl));
    assert.match(chooser, /furmosa.com\/account\/orders.*jd=fm_line_orders/);
    assert.match(await send('官網訂單', 'orders'), /furmosa.com\/account\/orders/);
    const history = await send('LINE 購物訂單', 'orders');
    assert.match(history, /LINE-123.*已付款.*等待出貨.*jd=fm_line_orders&help=1/);
    assert.doesNotMatch(history, /查看付款資訊/);
    assert.equal(history, await send('jd=fm_line_orders', 'orders'));
    for (const input of ['jd=fm_line_orders&number=LINE-123', 'LINE 購物訂單']) {
      assert.doesNotMatch(await send(input, 'orders', 'group'), /LINE-123|已付款/);
    }
    assert.equal(lookups, 2);
    assert.ok((await send('換罐訂單', 'orders')).includes(memberUrl));
    assert.equal(await send('換罐紀錄', 'orders'), await send('jd=jar_history', 'orders'));
    liff = false;
    assert.match(await send('換罐訂單', 'orders'), /jd=shop_support/);
    const intro = await send('換罐計畫', 'orders');
    assert.match(intro, /開始換罐/);
    assert.equal(await send('jd=fm_refill', 'orders'), intro);
    assert.equal(await send('jd=hub_jar&storeId=OLD', 'orders'), intro);
  });
});
