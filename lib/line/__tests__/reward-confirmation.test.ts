import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('legacy LINE selection only previews, and a fresh confirmation spends once for the exact offer', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const member = { id: 'm', name: '會員', storeId: 's', storeName: '原店', signupStore: null };
  const coupon = {
    id: 'coupon', rewardCode: 'R1', rewardName: '舊折價券', rewardType: 'grooming_coupon',
    couponFaceValue: 250, pointsRequired: 10, activeStatus: 'active', updatedAt: new Date(0),
    partnerMerchantId: null, partnerMerchant: null,
  };
  const gift = {
    ...coupon, id: 'gift', rewardCode: 'R2', rewardName: '玩具禮券', rewardType: 'gift',
    pointsRequired: 5, couponFaceValue: 80, internalCost: 50,
  };
  const catalogue = [coupon, gift];
  const ledger = [{ id: 'a', balanceAfter: 31, pointsChange: 31 }];
  const issued: string[] = [];
  let transactions = 0;
  let otherStorePoints = 0;
  let beforeLock: (() => void) | null = null;
  const db = {
    lineChatSession: { findUnique: async () => null },
    $executeRaw: async (sql: TemplateStringsArray) => {
      assert.match(sql.join(''), /UPDATE "LineChatSession" SET "step" = 'PAUSED_'/);
      return 0;
    },
    customer: { findFirst: async () => member, findUnique: async () => member },
    merchant: { findMany: async () => [] },
    store: { findMany: async () => [{ id: 'store-' + member.storeId, slug: member.storeId, name: member.storeName }] },
    customerService: { findUnique: async () => ({ serviceStatus: 'active' }) },
    rewardCatalog: {
      findMany: async () => catalogue,
      findUnique: async ({ where }: { where: { id: string } }) => catalogue.find(row => row.id === where.id),
    },
    memberPointsLedger: {
      findFirst: async () => ledger.at(-1),
      create: async ({ data }: { data: { pointsChange: number; balanceAfter: number } }) => {
        ledger.push({ ...data, id: String(ledger.length) });
        return ledger.at(-1);
      },
    },
    groomingCoupon: {
      findUnique: async () => null,
      create: async ({ data }: { data: { storeId: string; discountAmount: number } }) => {
        issued.push(`${data.storeId}:${data.discountAmount}`);
        return { id: 'c', ...data };
      },
    },
    rewardRedemption: {
      findFirst: async () => null,
      create: async ({ data }: { data: { rewardId: string } }) => {
        issued.push(data.rewardId);
        return { id: 'r' };
      },
    },
    marketingCostRecord: { findFirst: async () => null, create: async () => ({}) },
    statusAuditLog: { create: async () => ({}) },
    $queryRaw: async (query: TemplateStringsArray) => {
      if (query.join('').includes('AS "storeKey"')) return [{ ...member, storeKey: 'store-' + member.storeId }];
      if (query.join('').includes('AS "pointsBalance"')) {
        return [{ pointsBalance: ledger.at(-1)!.balanceAfter - otherStorePoints }];
      }
      if (query.join('').includes('FROM "Customer"')) {
        assert.match(query.join(''), /FOR NO KEY UPDATE/);
        return [{ id: member.id }];
      }
      assert.match(query.join(''), /pg_advisory_xact_lock/);
      beforeLock?.();
      beforeLock = null;
      return [];
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      transactions++;
      return run(db);
    },
  };
  type Reply = { text?: string; contents?: { footer: { contents: { action: { data: string } }[] } } };
  const replies: Reply[] = [];
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma: db };
    if (request === '@/lib/line/reply') return {
      replyLineText: async (_: string, text: string) => replies.push({ text }),
      replyLineMessage: async (_: string, messages: Reply[]) => replies.push(...messages),
    };
    return original(request, ...args);
  });
  const { handleLineWebhookEvent } = createRequire(import.meta.url)('../handle-event') as typeof import('../handle-event');
  mock.mock.restore();
  const send = async (input: string, type = 'user') => {
    const source = { type, userId: 'reward-member' };
    const token = 'reply-' + replies.length;
    const before = replies.length;
    await handleLineWebhookEvent(input.startsWith('jd=')
      ? { type: 'postback', source, replyToken: token, postback: { data: input } }
      : { type: 'message', source, replyToken: token, message: { id: token, type: 'text', text: input } });
    const batch = replies.slice(before);
    assert.equal(batch.length, batch[0]?.text?.includes('上次確認已失效') ? 2 : 1);
    return JSON.stringify(batch);
  };
  const button = () => {
    const data = replies.at(-1)?.contents?.footer.contents[0].action.data;
    assert.ok(data && data.startsWith('jd=cp_reward_ok&') && data.length < 300);
    return data;
  };

  otherStorePoints = 28;
  assert.match(await send('兌換 1'), /目前有 3 點/);
  assert.match(await send('jd=cp_groom'), /目前有 3 點/);
  assert.equal(transactions, 0);
  assert.deepEqual(issued, []);
  otherStorePoints = 0;
  assert.match(await send('兌換 1', 'group'), /一對一/);
  assert.match(await send('jd=rd&i=1', 'group'), /一對一/);
  await send('jd=cp_groom');
  const nativeConfirmation = replies.at(-1)?.contents?.footer.contents[0].action.data;
  assert.ok(nativeConfirmation?.startsWith('jd=cp_groom_ok&rev='));
  const preview = await send('兌換 1');
  assert.match(preview, /NT\$200 店家折價券/);
  assert.match(preview, /僅限 原店/);
  assert.match(preview, /扣 10 點，剩 21 點/);
  const confirm = button();
  assert.equal(await send('jd=rd&i=1&rev=fake'), preview);
  assert.equal(await send('兌換 R1'), preview);
  assert.equal(await send('jd=rd&id=coupon'), preview);
  assert.match(await send(confirm, 'group'), /一對一/);
  member.storeId = 'new';
  member.storeName = '新店';
  assert.match(await send(confirm), /失效.*新店/);
  assert.notEqual(button(), confirm);
  member.storeId = 's';
  member.storeName = '原店';
  coupon.updatedAt = new Date(1);
  assert.match(await send(confirm), /失效/);
  await send('兌換 1');
  const current = button();
  catalogue.reverse();
  assert.match(await send('jd=rd&i=1'), /玩具禮券/);
  const outdatedGift = button();
  assert.equal(transactions, 0);
  assert.deepEqual(issued, []);
  assert.match(await send(current), /NT\$200 店家折價券.*失效.*原店/);
  const reordered = button();
  assert.notEqual(reordered, current);
  assert.equal(transactions, 0);
  assert.match(await send(reordered), /兌換成功.*200 元.*剩餘點數：21 點/);
  assert.match(await send(reordered), /失效.*剩 11 點/);
  assert.match(await send(outdatedGift), /失效.*剩 16 點/);
  assert.deepEqual(issued, ['s:200']);

  const giftPreview = await send('兌換 1');
  assert.match(giftPreview, /玩具禮券.*扣 5 點，剩 16 點.*面額 NT\$80.*原店/);
  const unavailable = button();
  catalogue.shift();
  assert.match(await send(unavailable), /失效/);
  catalogue.unshift(gift);
  gift.couponFaceValue = 90;
  assert.match(await send(unavailable), /失效.*面額 NT\$90/);
  await send('jd=rd&i=1');
  const conflict = button();
  beforeLock = () => ledger.push({ id: 'extra', pointsChange: 1, balanceAfter: 22 });
  assert.match(await send(conflict), /失效.*剩 17 點/);
  assert.deepEqual(issued, ['s:200']);
  await send('jd=rd&i=1');
  const currentGift = button();
  assert.match(await send(currentGift), /玩具禮券.*剩 17 點/);
  assert.match(await send(currentGift), /失效/);
  assert.deepEqual(issued, ['s:200', 'gift']);
  assert.match(await send(nativeConfirmation!), /失效.*目前有 17 點.*剩 7 點/);
  const renewed = replies.at(-1)?.contents?.footer.contents[0].action.data;
  assert.ok(renewed && renewed !== nativeConfirmation && renewed.startsWith('jd=cp_groom_ok&rev='));
  assert.deepEqual(ledger.map(entry => entry.pointsChange), [31, -10, 1, -5]);
  ledger.push({ id: 'later', pointsChange: -14, balanceAfter: 3 });
  assert.match(await send(currentGift), /目前有 3 點，再集 2 點/);
  assert.match(await send(reordered), /目前有 3 點.*還差 7 點/);
  assert.match(await send(renewed), /目前有 3 點.*還差 7 點/);
  assert.deepEqual(issued, ['s:200', 'gift']);
});
