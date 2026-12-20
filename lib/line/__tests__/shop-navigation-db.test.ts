import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_NAVIGATION_TEST === '1' && process.env.CI === 'true'
  && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test'
  && process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('查點數只暫停本人收件，切換註冊後購物車不延長期限，過期移除原收件內容', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  assert.equal(process.env.DATABASE_URL, process.env.DIRECT_URL);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const { pauseLineShopForNavigation, getLineShopCartMessages } = await import('../shop-checkout');
  const { clearLineChatSession, upsertLineChatSession, parseRegisterDraft } = await import('../chat-session');
  const uid = randomUUID();
  const other = randomUUID();
  const updatedAt = new Date(Date.now() - 31 * 60_000);
  const payload = JSON.stringify({ recipientName: 'CI 收件人', items: [
    { productId: 'p1', title: '小物', variantId: 'v1', variantTitle: '大款', price: 180, quantity: 1 },
  ] });
  await prisma.lineChatSession.createMany({ data: [uid, other].map(lineUserId =>
    ({ lineUserId, flow: 'shop', step: 'ASK_PHONE', payload, updatedAt })) });
  const read = (lineUserId = uid) => prisma.lineChatSession.findUniqueOrThrow({ where: { lineUserId } });
  await Promise.all([pauseLineShopForNavigation(uid, true), pauseLineShopForNavigation(uid, true)]);
  const paused = await read();
  assert.equal(paused.step, 'PAUSED_ASK_PHONE');
  assert.equal(paused.payload, payload);
  assert.deepEqual(paused.updatedAt, updatedAt);
  assert.equal((await read(other)).step, 'ASK_PHONE');

  await upsertLineChatSession(uid, 'register', 'phone', { name: 'CI 會員' });
  assert.deepEqual(parseRegisterDraft((await read()).payload), { name: 'CI 會員' });
  await clearLineChatSession(uid);
  const restored = await read();
  assert.deepEqual(restored, paused);
  const expiredAt = new Date(Date.now() - 25 * 60 * 60_000);
  await prisma.lineChatSession.update({ where: { lineUserId: uid }, data: { updatedAt: expiredAt } });
  assert.match(JSON.stringify(await getLineShopCartMessages(uid)), /24 小時/);
  const cleared = await read();
  assert.deepEqual(JSON.parse(cleared.payload), { items: [] });
  assert.deepEqual(cleared.updatedAt, expiredAt);
  assert.equal((await read(other)).payload, payload);
});
