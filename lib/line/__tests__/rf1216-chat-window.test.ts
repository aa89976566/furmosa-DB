import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('獨立 Preview 只回覆測試會員的 4so6 原單一次，逾時、重送與其他事件均不回覆', async t => {
  const env = {
    VERCEL_GIT_COMMIT_SHA: 'abcdef01'.repeat(5),
    APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    EXTERNAL_EFFECTS_MODE: 'disabled', LINE_LIFF_ID_REFILL: '2011004252-lFGArUGj',
    LINE_PREVIEW_CHANNEL_SECRET: 'synthetic-only-secret',
    LINE_PREVIEW_CHANNEL_ACCESS_TOKEN: 'synthetic-only-access',
  };
  const prior = Object.keys(env).map(key => [key, process.env[key]] as const);
  t.after(() => {
    for (const [k,v] of prior) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  Object.assign(process.env, env);
  const start = Date.parse('2026-12-25T21:25:41Z');
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const uid = 'U' + 'a'.repeat(32);
  const bot = 'U' + 'b'.repeat(32);
  const id = 'cmxqsytas0002yzwn1p5i4so6';
  const row = {
    id, merchant: { name: '好好寵物美容' }, merchantId: 'shop', status: 'completed',
    requestedFlavourId: 'f', requestedFlavour: { name: '菜菜雞' }, deliveredFlavour: null,
    orderType: 'first', deliveryMode: 'first', totalAmount: 129, baseAmount: 129, extraAmount: 0,
    paidAt: new Date(start), createdAt: new Date(start), payments: [], auditLogs: [],
  };
  const lookups: any[] = [];
  const orders: any[] = [];
  const load = createRequire(import.meta.url);
  const path = load.resolve('@/lib/prisma');
  const old = load.cache[path];
  const mock = new Module(path);
  mock.exports = { prisma: {
    customer: { findMany: async ({ where }: any) => where.lineUserId === uid ? [{ id: 'own' }] : [] },
    refillOrder: {
      findUnique: async ({ where, select }: any) => {
        if (where.customerId === 'own' && where.id === id && where.status === 'completed' && where.totalAmount === 129)
          return {paidAt:row.paidAt,completedAt:new Date(start),deliveryMode:'first',deliveredQuantity:1,deliveredFlavour:{name:'菜菜雞'}};
        lookups.push({ where, select });
        const owner = where.customer?.is ?? where.customer;
        const linked = owner?.lineUserId === uid || owner?.lineUserId?.not === null;
        return where.id === id && owner?.customerId === 'furmosa-9903' && linked &&
          where.status === 'completed' && where.totalAmount === 129 && where.merchant?.name === row.merchant.name
          ? { id } : null;
      },
      findMany: async ({ where, select }: any) => {
        orders.push(where);
        if (where.customerId !== 'own') return [];
        return select.status ? [row] : [{ id }];
      },
    },
  } };
  mock.loaded = true;
  load.cache[path] = mock;
  t.after(() => { if (old) load.cache[path] = old; else delete load.cache[path]; });

  const calls: string[] = [];
  const replies: any[] = [];
  let basicId = '@different';
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    calls.push(req.method + ' ' + req.url);
    if (req.headers.get('authorization') !== 'Bearer ' + env.LINE_PREVIEW_CHANNEL_ACCESS_TOKEN)
      return new Response(null, { status: 401 });
    if (req.url === 'https://api.line.me/v2/bot/info')
      return Response.json({ basicId, userId: bot });
    if (req.url === 'https://api.line.me/v2/bot/message/reply') {
      replies.push(await req.json());
      return Response.json({});
    }
    return new Response(null, { status: 403 });
  });
  const { GET, POST } = load('../../../app/api/line/preview-receipt/route') as
    typeof import('../../../app/api/line/preview-receipt/route');
  let seq = 0;
  const message = { type: 'text', id: '123456789', text: '換罐訂單 4so6' };
  const event = () => ({
    type: 'message', mode: 'active', timestamp: now, replyToken: 'c'.repeat(32),
    webhookEventId: '01H' + String(++seq).padStart(23, '0'), deliveryContext: { isRedelivery: false },
    source: { type: 'user', userId: uid }, message,
  });
  const submit = (events: unknown[], destination = bot, signed = true) => {
    const body = JSON.stringify({ destination, events });
    const signature = createHmac('sha256', env.LINE_PREVIEW_CHANNEL_SECRET).update(body).digest('base64');
    return POST(new Request('https://example.invalid/api/line/preview-receipt', {
      method: 'POST', body, headers: { 'x-line-signature': signed ? signature : 'invalid' },
    }));
  };

  assert.equal((await submit([event()], bot, false)).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await submit([event()])).status, 403);
  assert.equal(lookups.length, 0);
  assert.equal(replies.length, 0);
  basicId = '@333huqke';
  assert.equal((await GET()).status, 204);
  assert.deepEqual(lookups.pop().where.customer.lineUserId, { not: null });
  assert.equal((await submit([])).status, 200);
  assert.equal((await submit([event()], 'U' + 'd'.repeat(32))).status, 403);
  await submit([event(), event()]);
  for (const change of [
    { source: { type: 'group', userId: uid } }, { deliveryContext: { isRedelivery: true } },
    { timestamp: start - 120_000 }, { mode: 'standby' }, { replyToken: '' }, { webhookEventId: '' },
    { message: { ...message, text: '換罐訂單 xxxx' } }, { message: { ...message, text: '前往付款' } },
  ]) await submit([{ ...event(), ...change }]);
  assert.equal(lookups.length, 0);
  for (const [key,original] of Object.entries(env)) {
    process.env[key] = '';
    assert.equal((await submit([event()])).status, 410, key);
    process.env[key] = original;
  }
  now = start + 3_600_000;
  assert.equal((await submit([event()])).status, 410);
  now = start;
  assert.equal(lookups.length, 0);
  await submit([{ ...event(), source: { type: 'user', userId: 'U' + 'd'.repeat(32) } }]);
  assert.equal(orders.length, 0);
  assert.equal(replies.length, 0);

  const valid = event();
  assert.equal((await submit([valid])).status, 200);
  await submit([valid]);
  assert.deepEqual(lookups.at(-1)?.select, { id: true });
  assert.deepEqual(lookups.at(-1)?.where.customer, { customerId: 'furmosa-9903', lineUserId: uid });
  assert.deepEqual(orders, [
    { customerId: 'own', id: { endsWith: '4so6' } }, { customerId: 'own', id },
  ]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].replyToken, valid.replyToken);
  assert.equal(replies[0].messages.length, 1);
  const card = replies[0].messages[0];
  assert.equal(card.type, 'flex');
  assert.equal(card.contents.type, 'bubble');
  assert.match(JSON.stringify(card), /已領取.*菜菜雞.*NT\$129.*好好寵物美容.*4so6/);
  assert.doesNotMatch(JSON.stringify(card), /付款|綠界|ecpay/i);
  const actions = card.contents.body.contents.filter((i: any) => i.action).map((i: any) => i.action);
  assert.deepEqual(actions, [{
    type: 'postback', label: '查看詳情', displayText: '查看換罐明細 · 4so6', data: 'jd=fm_refill_orders&receipt=' + id,
  }]);
  const tap = { ...event(), type: 'postback', message:undefined, postback: {data: actions[0].data} };
  await submit([{ ...tap, source: {type:'group',userId:uid} }]);
  await submit([{ ...tap, postback:{data:'jd=fm_refill_orders&receipt=wrong'} }]);
  await submit([{ ...tap, deliveryContext: {isRedelivery:true} }]);
  await submit([{ ...tap, webhookEventId:event().webhookEventId, source:{type:'user',userId:'other'} }]);
  assert.equal(replies.length,1);
  assert.equal((await submit([tap])).status,200);
  await submit([tap]);
  assert.equal(replies.length,2);
  const sheet = replies[1].messages[0];
  assert.equal(sheet.altText,'已領取｜換罐明細');
  assert.match(JSON.stringify(sheet),/首罐.*NT\$129.*菜菜雞.*好好寵物美容.*付款時間.*領取時間.*4so6/);
  assert.deepEqual(sheet.contents.body.contents.at(-1).action, {
    type:'uri', label:'開啟原單頁', uri:'https://liff.line.me/' + env.LINE_LIFF_ID_REFILL + '?orderId=' + id + '&previewRun=abcdef01',
  });
  assert.deepEqual([...new Set(calls)].sort(), [
    'GET https://api.line.me/v2/bot/info', 'POST https://api.line.me/v2/bot/message/reply',
  ]);
});
