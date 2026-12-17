import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('two distinct LINE messages for the same delivered jar credit the member only once', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const member = { id: 'member', customerId: 'offline', name: '測試會員', storeId: 'shop' };
  const jar = {
    id: 'jar', code: '01234567', status: 'issued', pointValue: 1,
    redeemedByCustomerId: member.id, issuedMerchantId: member.storeId,
  };
  type Entry = { sourceType: string; sourceRefId: string; customerId: string; pointsChange: number; balanceAfter: number };
  const ledger: Entry[] = [];
  const replies: { token: string; text: string }[] = [];
  const db = {
    lineChatSession: { findUnique: async () => null },
    campaignApplication: { findFirst: async () => null },
    customer: { findFirst: async () => member, findUnique: async () => member },
    customerService: { findUnique: async () => ({ serviceStatus: 'active' }) },
    merchant: { findMany: async () => [{ id: member.storeId }] },
    rewardRedemption: { count: async () => 0 },
    refillOrder: { findFirst: async () => ({ id: 'completed-preorder' }) },
    jarCode: {
      findUnique: async ({ where }: { where: { code?: string; id?: string } }) =>
        where.code === jar.code || where.id === jar.id ? { ...jar } : null,
      updateMany: async ({ data }: { data: Partial<typeof jar> }) => {
        assert.equal(jar.status, 'issued');
        Object.assign(jar, data);
        return { count: 1 };
      },
      count: async () => Number(jar.status === 'used'),
      findMany: async () => jar.status === 'used' ? [jar] : [],
    },
    memberPointsLedger: {
      findFirst: async () => ledger.at(-1) ?? null,
      create: async ({ data }: { data: Entry }) => {
        ledger.push(data);
        return { id: 'entry', ...data };
      },
    },
    $queryRaw: async () => [],
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
  };
  // Use real message parsing, redemption, points calculation and reply formatting.
  const require = createRequire(import.meta.url);
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma: db };
    if (request === '@/lib/line/reply') return {
      replyLineText: async (token: string, text: string) => replies.push({ token, text }),
      replyLineMessage: async (token: string, messages: { text: string }[]) =>
        replies.push({ token, text: messages[0].text }),
    };
    return original(request, ...args);
  });
  const { handleLineWebhookEvent } = require('../handle-event') as typeof import('../handle-event');
  mock.mock.restore();
  const send = (id: string) => handleLineWebhookEvent({
    type: 'message', webhookEventId: 'event-' + id, replyToken: 'reply-' + id,
    source: { type: 'user', userId: 'offline-line-user' },
    message: { id, type: 'text', text: jar.code },
  });

  await send('1');
  assert.equal(jar.status, 'used');
  assert.equal(replies[0].token, 'reply-1');
  assert.match(replies[0].text, /序號登錄成功[\s\S]*\+1/);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].sourceType, 'jar_code_redeem');
  assert.equal(ledger[0].sourceRefId, jar.id);
  assert.equal(ledger[0].customerId, member.id);
  assert.equal(ledger[0].pointsChange, 1);
  assert.equal(ledger[0].balanceAfter, 1);

  await send('2');
  assert.equal(replies.length, 2);
  assert.deepEqual(replies[1], { token: 'reply-2', text: '序號已使用' });
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].balanceAfter, 1);
});
