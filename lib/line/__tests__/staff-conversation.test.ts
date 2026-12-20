import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/lib/prisma';
import {
  beginStaffConversation, clearLineChatSession, getLineChatSession, leaveStaffConversation,
  upsertJibaLineChatSessionIfIdle, upsertLineChatSession, parseRegisterDraft,
} from '../chat-session';

const enabled = process.env.RF_ISOLATED_NAVIGATION_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('隔離資料庫：客服開始與離開只改本人對話，不延長註冊或購物車期限', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  const guest = randomUUID(), id = randomUUID();
  const lineUserId = { in: [guest, id] };
  t.after(async () => { await prisma.lineChatSession.deleteMany({ where: { lineUserId } }); });
  const hour = 3600000;
  const cartStart = new Date(Date.now() - hour * 23);
  await prisma.lineChatSession.create({
    data: { lineUserId: id, flow: 'shop', step: 'ASK_PHONE', updatedAt: cartStart,
      payload: JSON.stringify({ items: [{ title: '合成零食' }] }) },
  });
  await upsertLineChatSession(id, 'register', 'phone', { name: '合成暱稱' });
  const signup = await getLineChatSession(id);
  await Promise.all([beginStaffConversation(guest), beginStaffConversation(id)]);
  const paused = await getLineChatSession(id);
  assert.equal(paused?.flow, 'support');
  await beginStaffConversation(id);
  assert.equal(await upsertJibaLineChatSessionIfIdle(id, 'WAITING', {}), null);
  assert.deepEqual(await getLineChatSession(id), paused);
  assert.equal((await getLineChatSession(guest))?.payload, '{}');
  assert.equal(await leaveStaffConversation(guest), 'menu');
  assert.equal(await leaveStaffConversation(guest), 'inactive');
  assert.equal(await getLineChatSession(guest), null);
  assert.equal(await leaveStaffConversation(id), 'register');
  const resumed = await getLineChatSession(id);
  assert.equal(resumed?.updatedAt.getTime(), signup?.updatedAt.getTime());
  assert.equal(resumed?.step, 'phone');
  assert.deepEqual(parseRegisterDraft(resumed!.payload), { name: '合成暱稱' });
  await clearLineChatSession(id);
  const cart = await getLineChatSession(id);
  assert.equal(cart?.updatedAt.getTime(), cartStart.getTime());
  assert.match(cart!.payload, /合成零食/);
  assert.doesNotMatch(cart!.payload, /合成暱稱/);
  await prisma.lineChatSession.update({ where: { lineUserId: id }, data: { updatedAt: new Date(Date.now() - hour * 25) } });
  await beginStaffConversation(id);
  assert.equal(await leaveStaffConversation(id), 'cart');
  assert.deepEqual(JSON.parse((await getLineChatSession(id))!.payload), { items: [] });
  assert.equal(await prisma.customer.count({ where: { lineUserId } }), 0);
});
