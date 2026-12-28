import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('two distinct LINE messages for the same delivered jar credit the member only once', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const member = { id: 'member', customerId: 'offline', name: '測試會員', storeId: 'shop', storeName: '測試店' };
  const jar = {
    id: 'jar', code: '01234567', status: 'issued', pointValue: 1, issuedAt: new Date(),
    redeemedByCustomerId: member.id, issuedMerchantId: member.storeId, returnedMerchantId: null as string | null,
  };
  type Entry = { id: string; sourceType: string; sourceRefId: string; customerId: string; pointsChange: number; balanceAfter: number };
  const ledger: Entry[] = [];
  type Card = {
    type: 'flex';
    altText: string;
    contents: {
      body: { contents: { text: string }[] };
      footer: { contents: { style: string; color: string; height: string; action: { type: string; label: string; data: string; text: string } }[] };
    };
  };
  const replies: { token: string; text?: string; card?: Card }[] = [];
  const reads = { sessions: 0, history: 0, balance: 0, count: 0 };
  let pointCards = 0;
  let snapshotMember = member;
  let otherStorePoints = 0;
  let transactions = 0;
  const db = {
    $executeRaw: async (sql: TemplateStringsArray) => {
      assert.match(sql.join(''), /UPDATE "LineChatSession" SET "step" = 'PAUSED_'/);
      return 0;
    },
    lineChatSession: { findUnique: async () => { reads.sessions++; return null; } },
    campaignApplication: { findFirst: async () => null },
    customer: { findFirst: async () => member, findUnique: async () => member },
    customerService: { findUnique: async () => ({ serviceStatus: 'active' }) },
    merchant: { findMany: async () => [{ id: member.storeId, merchantId: member.storeId }] },
    store: { findMany: async () => [{ id: 's', slug: member.storeId, name: member.storeName }] },
    rewardRedemption: { count: async () => 0 },
    groomingCoupon: {
      count: async () => 0,
      findUnique: async () => null,
      create: async ({ data }: { data: object }) => ({ id: 'coupon-1', ...data }),
    },
    refillOrder: {
      findFirst: async () => ({ id: 'completed-preorder' }),
      findMany: async ({ where, take }: { where: unknown; take: number }) => {
        assert.deepEqual(where, { newContainerSerial: jar.code });
        assert.equal(take, 2);
        return [{ id: 'completed-preorder', merchantId: member.storeId, customerId: member.id,
          status: 'completed', completedAt: new Date(), paidAt: new Date(), newContainerSerial: jar.code }];
      },
    },
    jarCode: {
      findUnique: async ({ where }: { where: { code?: string; id?: string } }) =>
        where.code === jar.code || where.id === jar.id ? { ...jar } : null,
      updateMany: async ({ data }: { data: Partial<typeof jar> }) => {
        assert.equal(jar.status, 'issued');
        Object.assign(jar, data);
        return { count: 1 };
      },
      count: async () => { reads.count++; return Number(jar.status === 'used'); },
      findMany: async () => { reads.history++; return jar.status === 'used' ? [jar] : []; },
    },
    memberPointsLedger: {
      findMany: async ({ where }: { where: { OR: Partial<Entry>[] } }) => ledger.filter(entry =>
        where.OR.some(source => entry.sourceType === source.sourceType && entry.sourceRefId === source.sourceRefId)),
      findFirst: async ({ where }: { where: Partial<Entry> }) => {
        reads.balance++;
        return [...ledger].reverse().find(entry =>
          Object.entries(where).every(([key, value]) => entry[key as keyof Entry] === value)
        ) ?? null;
      },
      create: async ({ data }: { data: Omit<Entry, 'id'> }) => {
        const row = { id: 'entry-' + ledger.length, ...data };
        ledger.push(row);
        return row;
      },
    },
    $queryRaw: async (query: TemplateStringsArray, ...args: unknown[]) => {
      if (query.join('').includes('FROM "jar_codes"')) {
        assert.match(query.join(''), /FOR UPDATE/);
        assert.deepEqual(args, [jar.code]);
        return [{ id: jar.id }];
      }
      if (query.join('').includes('FOR NO KEY UPDATE')) {
        assert.deepEqual(args, [member.id]);
        return [{ id: member.id }];
      }
      if (query.join('').includes('AS "jarPointsMerchantId"')) {
        assert.equal(args.at(-1), member.id);
        return [{ jarPointsMerchantId: member.storeId, hasBinding: true }];
      }
      if (query.join('').includes('pg_advisory_xact_lock')) return [];
      if (query.join('').includes('AS "pointsBalance"') && !query.join('').includes('AS "storePointsBalance"')) {
        const keys = (args[0] as { values: unknown[] }).values;
        assert.ok(keys.includes(member.id) && keys.includes(member.storeId));
        return [{ pointsBalance: ledger.at(-1)?.balanceAfter ?? 0 }];
      }
      assert.equal(args.length, 2);
      assert.equal(args[1], 'offline-line-user');
      assert.match(query.join(''), /WHERE c\."lineUserId" = /);
      const fields = (args[0] as { sql: string }).sql;
      assert.match(fields, /ORDER BY l\.created_at DESC, l\.id DESC/);
      assert.match(fields, /j\.redeemed_by_customer_id = c\.id AND j\.status = 'used'/);
      pointCards++;
      reads.balance++;
      reads.count++;
      const pointsBalance = ledger.at(-1)?.balanceAfter ?? 0;
      return [{ ...snapshotMember, pointsBalance, storePointsBalance: pointsBalance - otherStorePoints,
        jarsDeposited: Number(jar.status === 'used'), availableCouponCount: 2, pendingPreorderCount: 1 }];
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
      transactions++;
      return run(db);
    },
  };
  // Use real message parsing, redemption, points calculation and reply formatting.
  const require = createRequire(import.meta.url);
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma: db };
    if (request === '@/lib/line/reply') return {
      replyLineText: async (token: string, text: string) => replies.push({ token, text }),
      replyLineMessage: async (token: string, messages: (Card | { type: 'text'; text: string })[]) => {
        const [message] = messages;
        if (message.type === 'flex') assert.equal(messages.length, 1);
        replies.push(message.type === 'flex' ? { token, card: message } : { token, text: message.text });
      },
    };
    return original(request, ...args);
  });
  const { handleLineWebhookEvent } = require('../handle-event') as typeof import('../handle-event');
  mock.mock.restore();
  const send = (id: string, text = jar.code, source = 'user') => handleLineWebhookEvent({
    type: 'message', webhookEventId: 'event-' + id, replyToken: 'reply-' + id,
    source: { type: source, userId: 'offline-line-user' },
    message: { id, type: 'text', text },
  });

  await send('1');
  assert.equal(jar.status, 'used');
  assert.equal(replies[0].token, 'reply-1');
  const first = replies[0].card;
  assert.ok(first);
  assert.match(first.altText, /序號登錄成功.*\+1/);
  assert.match(JSON.stringify(first), /本店目前點數：1 點.*全部點數：1 點.*再集 9 點即可兌換 NT\$200 店家折價券/);
  assert.equal(pointCards, 0, 'use only the two balances already returned by the transaction');
  assert.doesNotMatch(JSON.stringify(first), /01234567|罐庫|後台/);
  const firstAction = first.contents.footer.contents[0].action;
  assert.deepEqual(firstAction, { type: 'message', label: '查看我的點數', text: '查看我的點數' });
  assert.equal(reads.history, 0);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].sourceType, 'jar_code_redeem');
  assert.equal(ledger[0].sourceRefId, jar.id);
  assert.equal(ledger[0].customerId, member.id);
  assert.equal(ledger[0].pointsChange, 1);
  assert.equal(ledger[0].balanceAfter, 1);

  const firstClaimTransactions = transactions;
  await send('2');
  assert.equal(pointCards, 1, 'one current member snapshot for both balances on a repeat');
  assert.equal(transactions, firstClaimTransactions, 'verified duplicate must not open another write transaction');
  assert.equal(replies.length, 2);
  assert.equal(replies[1].token, 'reply-2');
  const duplicate = replies[1].card;
  assert.ok(duplicate);
  assert.match(duplicate.altText, /這罐已經集過點囉！/);
  assert.deepEqual(duplicate.contents.body.contents.map(item => item.text), [
    '這罐已經集過點囉！',
    '這組序號已成功累積 1 點，不會重複加點。\n本店目前點數：1 點\n全部點數：1 點（各店分開計算）\n再集 9 點即可兌換 NT$200 店家折價券。',
  ]);
  const buttons = duplicate.contents.footer.contents;
  assert.equal(buttons.length, 1);
  const [button] = buttons;
  assert.equal(button.style, 'primary');
  assert.equal(button.color, '#2368B5');
  assert.equal(button.height, 'md');
  assert.deepEqual(button.action, firstAction);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].balanceAfter, 1);

  // One tap should yield one fresh card, without reading checkout state or old serials.
  ledger.push({ ...ledger[0], id: 'later', sourceType: 'adjustment', sourceRefId: 'later', pointsChange: 12, balanceAfter: 13 });
  const tap = (id: string, data: string, source = 'user') => handleLineWebhookEvent({
    type: 'postback', webhookEventId: 'event-' + id, replyToken: 'reply-' + id,
    source: { type: source, userId: 'offline-line-user' }, postback: { data },
  });
  Object.assign(reads, { sessions: 0, history: 0, balance: 0, count: 0 });
  pointCards = 0;
  await send('3', button.action.text);
  assert.equal(pointCards, 1, 'one snapshot for membership, points and jar count');
  assert.equal(replies.length, 3);
  assert.deepEqual(reads, { sessions: 0, history: 0, balance: 1, count: 1 });
  const points = replies[2].card;
  assert.ok(points);
  assert.equal(points.altText, '點數折價券');
  assert.match(JSON.stringify(points), /可用折價券：2 張/);
  assert.match(JSON.stringify(points), /目前可兌 1 張，兌換後下張進度 3\/10/);
  assert.match(JSON.stringify(points), /目前點數：13/);
  assert.match(JSON.stringify(points), /兌換 NT\$200 折價券/);
  await send('success-tap', firstAction.text);
  assert.equal(pointCards, 2, 'both receipt buttons read a fresh snapshot');
  assert.deepEqual(replies.at(-1)?.card, points);
  await tap('offer', points.contents.footer.contents[0].action.data);
  assert.equal(replies.at(-1)?.card?.altText, '兌換 NT$200 店家折價券');
  assert.deepEqual(reads, { sessions: 0, history: 0, balance: 3, count: 2 });
  assert.equal(ledger.length, 2);
  assert.doesNotMatch(JSON.stringify(points), /(?:差|再集|再) 7 點/);
  await tap('legacy-points', 'jd=cp_points');
  assert.deepEqual(replies.at(-1)?.card, points, 'older postback buttons still work');
  assert.equal(transactions, firstClaimTransactions);
  otherStorePoints = 11;
  await send('other-store-points');
  assert.match(JSON.stringify(replies.at(-1)?.card), /本店目前點數：2 點.*全部點數：13 點.*再集 8 點即可兌換 NT\$200/);
  otherStorePoints = 0;
  for (const changed of [{ ...member, id: 'other' }, { ...member, storeId: 'other' }]) {
    snapshotMember = changed;
    await send('changed-' + changed.id);
    assert.match(replies.at(-1)?.text ?? '', /暫時無法查詢會員資料/);
    assert.equal(replies.at(-1)?.card, undefined);
  }
  snapshotMember = member;
  for (const balance of [13, 10, 9, 0]) {
    ledger[1].pointsChange = balance - ledger[0].balanceAfter;
    ledger[1].balanceAfter = balance;
    await send('balance-' + balance);
    const raw = JSON.stringify(replies.at(-1)?.card);
    assert.ok(raw?.includes(`本店目前點數：${balance} 點`));
    assert.ok(raw?.includes(`全部點數：${balance} 點`));
    if (balance >= 10) {
      assert.match(raw, /可兌換 NT\$200 店家折價券/);
      assert.doesNotMatch(raw, /(?:差|再集|再) \d+ 點/);
    } else {
      assert.ok(raw.includes(`再集 ${10 - balance} 點`));
    }
  }

  // A used flag alone must not disclose a personal balance or imply a successful credit.
  const readsBeforeUnverified = pointCards;
  const expectGeneric = async (id: string, source = 'user') => {
    await send(id, jar.code, source);
    assert.deepEqual(replies.at(-1), { token: 'reply-' + id, text: '序號已使用' });
  };
  await send('group', jar.code, 'group');
  assert.match(replies.at(-1)?.text ?? '', /一對一/);
  await send('group-balance', button.action.text, 'group');
  assert.match(replies.at(-1)?.text ?? '', /一對一/);
  await tap('group-button', 'jd=cp_points', 'group');
  assert.match(replies.at(-1)?.text ?? '', /一對一/);
  await tap('group-coupon', 'jd=cp_groom_ok', 'group');
  assert.match(replies.at(-1)?.text ?? '', /一對一/);
  jar.redeemedByCustomerId = 'other-member';
  await expectGeneric('wrong-member');
  jar.redeemedByCustomerId = member.id;
  jar.returnedMerchantId = 'other-store';
  await expectGeneric('wrong-store');
  jar.returnedMerchantId = member.storeId;
  ledger[0].sourceRefId = 'other-jar';
  await expectGeneric('no-credit');
  assert.equal(pointCards, readsBeforeUnverified, 'no balance lookup without confirmed ownership');
  assert.equal(ledger.length, 2);

  // Even with enough points for two coupons, one confirmation can only spend ten.
  ledger[1].pointsChange = 20;
  ledger[1].balanceAfter = 21;
  await tap('legacy-confirm', 'jd=cp_groom_ok');
  const confirm = replies.at(-1)?.card?.contents.footer.contents[0].action.data;
  assert.ok(confirm && confirm.startsWith('jd=cp_groom_ok&rev=') && confirm.length < 300);
  assert.equal(ledger.length, 2);
  await send('again', '兌換店家折價券');
  assert.equal(replies.at(-1)?.card?.contents.footer.contents[0].action.data, confirm);
  await tap('confirm', confirm);
  assert.match(replies.at(-1)?.text ?? '', /兌換成功[\s\S]*200 元[\s\S]*剩餘點數：11 點/);
  await tap('double-tap', confirm);
  assert.match(replies.at(-1)?.text ?? '', /已失效/);
  assert.equal(ledger.length, 3);
  assert.equal(ledger[2].pointsChange, -10);
  assert.equal(ledger[2].balanceAfter, 11);
});
