import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import type { CouponView } from '@/lib/coupons/service';

function coupon(index: number, status: CouponView['status'] = 'available'): CouponView {
  return {
    id: 'internal-id-' + index, couponCode: 'FURMOSA-' + String(index).padStart(4, '0'),
    storeId: 'internal-store', storeName: '原店', discountAmount: index === 9 ? 250 : 200,
    status, type: 'grooming_200', pointsUsed: 10, createdAt: new Date('2026-01-01'),
    expiresAt: new Date(status === 'expired' ? '2026-01-31' : '2099-01-31'),
    redeemedAt: status === 'redeemed' ? new Date('2026-01-22') : null,
    redeemedStore: status === 'redeemed' ? '原店' : null,
    redeemedBy: null,
  };
}

test('LINE coupon pagination is read-only and scoped to the current private chat', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const load = createRequire(import.meta.url);
  const available = Array.from({ length: 9 }, (_, i) => coupon(i + 1));
  const owned = [...available, coupon(10, 'redeemed'), coupon(11, 'expired')];
  const queries: string[] = [];
  let unavailable = false;
  const prisma = {
    $executeRaw: async () => 0,
    customer: { findFirst: async ({ where }: { where: { lineUserId: string } }) =>
      where.lineUserId === 'guest' ? null : { id: where.lineUserId, storeId: 'new', storeName: '現店' } },
    groomingCoupon: { findMany: async ({ where }: { where: { customerId: string } }) => {
      queries.push(where.customerId);
      if (unavailable) throw Error('internal-error');
      return where.customerId === 'owner' ? owned : [coupon(9999)];
    } },
  };
  const replies: string[] = [];
  const reply = async (_token: string, value: unknown) => replies.push(JSON.stringify(value));
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === '@/lib/line/reply') return { replyLineMessage: reply, replyLineText: reply };
    if (request === '@/lib/line/rate-limit') return { checkLineRateLimit: () => ({ ok: true }) };
    return original(request, ...args);
  });
  const { handleLineWebhookEvent } = load('../handle-event') as typeof import('../handle-event');
  const { buildCouponListMessages } = load('../coupon-menu') as typeof import('../coupon-menu');
  mock.mock.restore();

  async function tap(data: string, userId = 'owner', type = 'user') {
    replies.length = 0;
    await handleLineWebhookEvent({ type: 'postback', source: { type, userId }, replyToken: 'offline', postback: { data } });
    assert.equal(replies.length, 1);
    assert.doesNotMatch(replies[0], /internal-|grooming_|後台|HQ|POS|未顯示/);
    return replies[0];
  }

  await t.test('original list action and next / previous buttons keep full codes and all three statuses', async () => {
    const first = await tap('jd=cp_list');
    assert.equal(first.match(/FURMOSA-\d{4}/g)?.length, 8);
    assert.doesNotMatch(first, /上一頁|FURMOSA-0009/);
    const next = JSON.parse(first)[0].contents.footer.contents[0].action;
    assert.deepEqual(next, { type: 'postback', label: '下一頁', data: 'jd=cp_list&page=2' });
    const second = await tap(next.data);
    assert.match(second, /FURMOSA-0009[^"]*250 元[^"]*原店[^"]*狀態：未使用/);
    assert.match(second, /FURMOSA-0010[^"]*狀態：已使用[^"]*使用時間/);
    assert.match(second, /FURMOSA-0011[^"]*狀態：已過期/);
    assert.doesNotMatch(second, /下一頁|FURMOSA-0008|現店/);
    const previous = JSON.parse(second)[0].contents.footer.contents[0].action;
    assert.deepEqual(previous, { type: 'postback', label: '上一頁', data: 'jd=cp_list&page=1' });
    assert.equal(await tap(previous.data), first);
    assert.deepEqual(queries, ['owner', 'owner', 'owner']);
  });

  await t.test('navigation never accepts another customer or leaks their coupons to groups', async () => {
    const count = queries.length;
    const own = await tap('jd=cp_list&page=2&customerId=owner', 'someone');
    assert.match(own, /FURMOSA-9999/);
    assert.doesNotMatch(own, /FURMOSA-0009/);
    assert.doesNotMatch(await tap('jd=cp_list&page=2', 'guest'), /FURMOSA-\d{4}/);
    assert.match(await tap('jd=cp_list&page=2', 'owner', 'group'), /一對一/);
    assert.deepEqual(queries.slice(count), ['someone']);
  });

  await t.test('bad page inputs fall back to the first, stale pages clamp to the last', async () => {
    for (const page of ['0', '-1', '2.5', '2&page=1', '2E0', '999999999999999999999']) {
      assert.match(await tap('jd=cp_list&page=' + page), /FURMOSA-0001/);
    }
    assert.match(await tap('jd=cp_list&page=3'), /FURMOSA-0009/);
  });

  await t.test('a temporary read failure retries the same page without claiming there are no coupons', async () => {
    unavailable = true;
    const error = await tap('jd=cp_list&page=2');
    assert.match(error, /重新查詢/);
    assert.doesNotMatch(error, /目前沒有折價券/);
    unavailable = false;
    assert.match(await tap(JSON.parse(error)[0].quickReply.items[0].action.data), /FURMOSA-0009/);
  });

  await t.test('an exact page has no arrows, and long store names keep a middle page within one Flex bubble', () => {
    const one = buildCouponListMessages({ available: available.slice(0, 8), redeemed: [], expired: [] });
    assert.doesNotMatch(JSON.stringify(one), /上一頁|下一頁/);
    const name = '長店名'.repeat(100) + '甲分店';
    const redeemed = Array.from({ length: 17 }, (_, i) => ({
      ...coupon(i + 1, 'redeemed'), storeName: name, redeemedStore: name,
    }));
    const middle = buildCouponListMessages({ available: [], redeemed, expired: [] }, 2);
    assert.equal(middle.length, 1);
    const raw = JSON.stringify(middle);
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 10 * 1024);
    assert.match(raw, /甲分店/);
    assert.match(raw, /上一頁.*cp_list&page=1.*下一頁.*cp_list&page=3/);
    assert.doesNotMatch(raw, /出示未使用的券/);
  });
});
