import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('my coupons reads once per tap, respects ownership and shows live expiry and POS use', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const member = { id: 'member', storeId: 'current', storeName: '現店' };
  const coupon = { customerId: member.id, storeName: '原店', discountAmount: 200, status: 'available' };
  const later = new Date(Date.now() + 86400000);
  const earlier = new Date(Date.now() - 86400000);
  const rows = [
    { ...coupon, couponCode: 'LIVE', expiresAt: later },
    { ...coupon, couponCode: 'OTHER', expiresAt: later, customerId: 'other' },
    { ...coupon, couponCode: 'STALE', expiresAt: earlier },
    { ...coupon, couponCode: 'USED', expiresAt: earlier, status: 'redeemed' },
  ];
  const calls: string[] = [];
  const prisma = {
    $executeRaw: async (sql: TemplateStringsArray) => {
      assert.match(sql.join(''), /UPDATE "LineChatSession" SET "step" = 'PAUSED_'/);
      return 0;
    },
    customer: {
      findFirst: async ({ where }: { where: { lineUserId: string } }) =>
        where.lineUserId === 'owner' ? member : null,
    },
    groomingCoupon: {
      findMany: async ({ where }: { where: { customerId: string } }) => {
        calls.push('read');
        assert.deepEqual(where, { customerId: member.id });
        return rows.filter(row => row.customerId === where.customerId);
      },
      updateMany: async ({ where }: { where: { customerId: string } }) => {
        calls.push('expire');
        assert.equal(where.customerId, member.id);
      },
    },
  };
  const replies: string[] = [];
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === '@/lib/line/reply') return {
      replyLineMessage: async (_token: string, messages: unknown[]) => replies.push(JSON.stringify(messages)),
    };
    return original(request, ...args);
  });
  const require = createRequire(import.meta.url);
  const { handleLinePostback } = require('../postback-actions') as typeof import('../postback-actions');
  const { listCouponsForCustomer } = require('../../coupons/service') as typeof import('../../coupons/service');
  mock.mock.restore();

  const tap = (id: string) => handleLinePostback('reply', id, 'jd=cp_list&customerId=other');
  await tap('owner');
  assert.deepEqual(calls, ['read']);
  assert.doesNotMatch(replies[0], /OTHER|現店/);
  assert.match(replies[0], /LIVE[^"]*原店[^"]*狀態：未使用/);
  assert.match(replies[0], /STALE[^"]*狀態：已過期/);
  assert.match(replies[0], /USED[^"]*狀態：已使用/);
  assert.equal(rows[2].status, 'available');
  rows[0].status = 'redeemed';
  await tap('owner');
  assert.match(replies[1], /LIVE[^"]*狀態：已使用/);
  await tap('guest');
  assert.doesNotMatch(replies[2], /LIVE|OTHER|STALE|USED/);
  assert.deepEqual(calls, ['read', 'read']);

  // Existing non-chat callers still persist expiry before reading.
  await listCouponsForCustomer(member.id);
  assert.deepEqual(calls, ['read', 'read', 'expire', 'read']);
});
