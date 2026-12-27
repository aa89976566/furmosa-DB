import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

test('獨立 Preview 限本人和原交付碼，兩次輸入回覆不同，過期和重送不受理', async t => {
  const env = {
    VERCEL_GIT_COMMIT_SHA: 'abcdef01'.repeat(5),
    LINE_LOGIN_CHANNEL_ID: '2011004252', APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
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
  const start = Date.parse('2026-12-27T22:13:57.000Z');
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const uid = 'U' + 'a'.repeat(32);
  const bot = 'U' + 'b'.repeat(32);
  const id = 'cmy6co9t50002kwfieowmirvi';
  const lookups: any[] = [];
  const load = createRequire(import.meta.url);
  const mockModule = (name:string, exports:unknown) => {
    const path = load.resolve(name);
    const old = load.cache[path];
    const mock = new Module(path);
    mock.exports = exports;
    mock.loaded = true;
    load.cache[path] = mock;
    t.after(() => { if (old) load.cache[path] = old; else delete load.cache[path]; });
  };
  let attempts = 0;
  mockModule('@/lib/refill/preview-payment-reconciliation', {isIsolatedPreview: () => process.env.VERCEL_ENV === 'preview'});
  mockModule('@/lib/jar-exchange/redeem-code',{redeemJarCode: async (customer:string, code:string, scope:any) => {
    assert.equal(customer,'own');
    assert.equal(code,'12345678');
    assert.equal(scope.refillOrderId,id);
    return ++attempts === 1 ? {ok:true, pointsEarned:1,balanceAfter:1} : {ok:false,alreadyCredited:true};
  }});
  mockModule('@/lib/jar-exchange/store-points',{getMemberStorePointsBalance:async()=>1});
  mockModule('@/lib/prisma',{prisma:{
    statusAuditLog:{createMany:async()=>({count:1})},
    refillOrder:{findUnique:async ({where}:any)=>{
      lookups.push({where});
      const owner = where.customer;
      return where.id === id && where.status === 'completed' && where.totalAmount===129 &&
        where.orderType === 'first' && where.deliveredQuantity===1 && where.merchantId==='merchant_haohao' &&
        owner.customerId==='furmosa-9903' && (owner.lineUserId===uid || owner.lineUserId?.not===null) &&
        (where.newContainerSerial==='12345678'||where.newContainerSerial?.not===null)
        ? {id,customerId:'own'} : null;
    }},
  }});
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
  const message = { type: 'text', id: '123456789', text: '12345678' };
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
  assert.equal((await submit([])).status,200);
  const first = event();
  for (const bad of [
    {...event(),source:{type:'user',userId:'other'}},
    {...event(),source:{type:'group',userId:uid}},
    {...event(),message:{...message,text:'77777777'}},
    {...event(),deliveryContext:{isRedelivery:true}},
    {...event(),timestamp:now-60000},
    {...event(),message:{...message,text:'付款'}},
  ]) assert.equal((await submit([bad])).status,200);
  assert.equal(attempts,0);
  assert.equal((await submit([first])).status,200);
  assert.equal((await submit([first])).status,200);
  assert.equal(attempts,1);
  assert.equal((await submit([event()])).status,200);
  assert.equal(attempts,2);
  assert.equal(replies.length,2);
  assert.match(replies[0].messages[0].altText,/登錄成功/);
  assert.match(replies[1].messages[0].altText,/已經集過點/);
  assert.ok(replies.every(x=>x.messages.length===1 && JSON.stringify(x.messages).includes('2011004252-lFGArUGj?view=profile')));
  process.env.VERCEL_ENV='production';
  assert.equal((await submit([event()])).status,410);
  process.env.VERCEL_ENV='preview';
  now += 30*60_000;
  assert.equal((await GET()).status,410);
  assert.equal((await submit([event()])).status,410);
  assert.equal(attempts,2);
});
