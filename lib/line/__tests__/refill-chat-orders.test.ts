import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { parseLineUserText } from '../parse-message';
import { menuTabReply } from '../menu-tabs';

test('private order lookup is scoped to the caller, including a suffix, without payments or point writes', async t => {
  const values = {
    APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    LINE_LIFF_ID_REFILL: '2011004252-lFGArUGj',
    VERCEL_GIT_COMMIT_SHA: '0d93babc'.repeat(5),
  };
  const old = { ...process.env };
  t.after(() => { for (const k of Object.keys(values)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });
  Object.assign(process.env, values);
  let mode = 'match';
  const ownerLookups: any[] = [];
  const orderLookups: any[] = [];
  const customers = async (arg: any) => {
    ownerLookups.push(arg);
    if (mode === 'error') throw Error('private-error');
    if (mode === 'guest') return [];
    return mode === 'ambiguous' ? [{ id:'own' },{ id:'other' }] : [{ id:'own' }];
  };
  const row = { id:'receipt4so6', merchant:{name:'測試店'}, merchantId:'a', status:'completed',
    requestedFlavourId:'flavour', requestedFlavour:{name:'菜菜雞'}, deliveredFlavour:null, orderType:'first',
    totalAmount:129, baseAmount:129, extraAmount:0, deliveryMode:'first', paidAt:new Date(), createdAt:new Date(),
    payments:[], auditLogs:[] };
  const orders = async (arg: any) => {
    orderLookups.push(arg);
    if (arg.include && arg.where.OR) return [];
    if (mode === 'none') return [];
    if (mode === 'collision') return [{id:'a4so6'}, {id:'b4so6'}];
    return arg.select.status ? [row] : [{id:row.id}];
  };
  const load = createRequire(import.meta.url);
  const path = load.resolve('@/lib/prisma');
  const previous = load.cache[path];
  const mock = new Module(path);
  const detailLookups: any[] = [];
  const details = async (arg: any) => {
    detailLookups.push(arg.where);
    if (mode === 'stale') return null;
    return { paidAt: mode === 'unpaid' ? null : row.paidAt, completedAt: new Date(), deliveryMode: row.deliveryMode,
      deliveredQuantity: 1, deliveredFlavour: {name:'菜菜雞'} };
  };
  mock.exports = {prisma:{customer:{findMany:customers},refillOrder:{findMany:orders,findUnique:details}}};
  mock.loaded = true;
  load.cache[path] = mock;
  t.after(() => { if (previous) load.cache[path] = previous; else delete load.cache[path]; });
  const { previewChatOrders, previewOrdersIntent } = load('../refill-chat-orders') as typeof import('../refill-chat-orders');
  const sent: string[] = [];
  const replyPath = load.resolve('../reply');
  const oldReply = load.cache[replyPath];
  const replyMock = new Module(replyPath);
  const capture = async (_token: string, value: unknown) => sent.push(JSON.stringify(value));
  replyMock.exports = { replyLineMessage: capture, replyLineText: capture };
  replyMock.loaded = true;
  load.cache[replyPath] = replyMock;
  t.after(() => { if (oldReply) load.cache[replyPath] = oldReply; else delete load.cache[replyPath]; });
  const { handleLineWebhookEvent } = load('../handle-event') as typeof import('../handle-event');
  const event = async (type: 'user' | 'group', value: string) => {
    const meta = {source:{type, userId:'line-user'},replyToken:'fake'};
    await handleLineWebhookEvent(value.startsWith('jd=')
      ? { ...meta, type:'postback', postback:{data:value} }
      : { ...meta, type:'message', message:{type:'text',text:value,id:'synthetic'} });
    assert.equal(sent.length,1);
    return sent.pop()!;
  };
  for (const value of ['我的訂單','換罐訂單','換罐訂單 4so6','jd=fm_refill_orders','jd=fm_orders']) {
    assert.match(await event('group',value),/一對一/);
  }
  assert.equal(ownerLookups.length,0);
  const cmd = parseLineUserText('換罐訂單 4so6');
  assert.deepEqual(cmd,{kind:'menu_action',action:'fm_refill_orders&tail=4so6'});
  assert.equal(previewOrdersIntent('fm_refill_orders'),true);
  assert.equal(previewOrdersIntent('fm_orders'),true);
  assert.equal(previewOrdersIntent('fm_line_orders'),false);
  assert.match(JSON.stringify(menuTabReply('fm_orders')), /jd=fm_refill_orders/);
  const read = async (q='jd=fm_refill_orders&tail=4so6', who='line-user') =>
    JSON.stringify(await previewChatOrders(who, new URLSearchParams(q)));
  const reply=await read();
  assert.match(reply,/菜菜雞/);
  assert.match(reply,/已領取/);
  assert.match(reply,/NT\$129/);
  assert.match(reply,/查看詳情/);
  assert.match(reply,/查看換罐明細 · 4so6/);
  const tap = 'jd=fm_refill_orders&receipt=receipt4so6';
  assert.ok(reply.includes(tap));
  assert.doesNotMatch(reply,/付款|private-error|line-user|points/);
  assert.deepEqual(ownerLookups[0].where,{lineUserId:'line-user'});
  assert.equal(ownerLookups[0].take,2);
  assert.deepEqual(orderLookups[0].where,{customerId:'own', id:{endsWith:'4so6'}});
  assert.equal(orderLookups[0].take,2);
  assert.equal(orderLookups[1].where.id,row.id);
  assert.match(await event('group',tap),/一對一/);
  assert.equal(detailLookups.length,0);
  const card = await event('user',tap);
  assert.match(card,/已領取｜換罐明細.*NT\$129.*菜菜雞.*領取時間.*4so6.*開啟原單頁/);
  assert.match(card,/2011004252-lFGArUGj\?orderId=receipt4so6&previewRun=0d93babc/);
  assert.deepEqual(detailLookups,[{id:row.id,customerId:'own',status:'completed',paidAt:{not:null},totalAmount:129}]);
  assert.doesNotMatch(await read('jd=fm_refill_orders&receipt=another'),/菜菜雞/);
  row.status='draft';
  assert.doesNotMatch(await read(),/previewRun=/);
  assert.doesNotMatch(await read(tap),/菜菜雞/);
  assert.equal(detailLookups.length,1);
  row.status='completed';
  for (mode of ['unpaid','stale','none','collision','guest','ambiguous']) assert.doesNotMatch(await read(tap),/菜菜雞/);
  mode='match';
  for (const value of ['我的訂單','換罐訂單','換罐訂單 4so6','jd=fm_refill_orders','jd=fm_orders']) {
    assert.match(await event('user',value),/已領取.*查看詳情/);
  }
  for (const q of ['jd=fm_orders','jd=fm_refill_orders']) assert.match(await read(q),/查看詳情/);
  for (const q of orderLookups) {
    for (const filter of q.where.OR ?? [q.where]) assert.equal(filter.customerId,'own');
  }
  const before=orderLookups.length;
  for (const q of ['jd=fm_refill_orders&tail=0%25__','jd=fm_refill_orders&tail=4so6&tail=abcd',
    tap+'&tail=4so6',tap+'&receipt=b',tap+'&after=a','jd=fm_orders&receipt=receipt4so6','jd=fm_refill_orders&receipt=..',
    'jd=fm_refill_orders&customerId=other','jd=fm_orders&after=abc','jd=fm_refill_orders&after=..']) {
    assert.doesNotMatch(await read(q),/菜菜雞/);
  }
  for (mode of ['ambiguous','error','guest']) assert.doesNotMatch(await read(),/菜菜雞|private-error/);
  assert.equal(orderLookups.length,before);
  for (mode of ['none','collision']) assert.doesNotMatch(await read(),/菜菜雞|查看詳情/);
  mode='match';
  const { VERCEL_GIT_COMMIT_SHA, ...guards } = values;
  process.env.VERCEL_GIT_COMMIT_SHA='other';
  assert.match(await read(tap), /orderId=receipt4so6"/);
  process.env.VERCEL_GIT_COMMIT_SHA=VERCEL_GIT_COMMIT_SHA;
  const n=ownerLookups.length;
  for (const [k,v] of Object.entries(guards)) {
    process.env[k]='other';
    assert.equal(previewOrdersIntent('fm_refill_orders'),false);
    assert.equal(await read(),'null');
    assert.notEqual(parseLineUserText('換罐訂單 4so6').kind,'menu_action');
    process.env[k]=v;
  }
  assert.equal(ownerLookups.length,n);
});
