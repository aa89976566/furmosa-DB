import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import targets from '@/config/deployment-targets.json';
import { prisma } from '@/lib/prisma';
import { dispatchPreviewReceipt, inspectPreviewReceipt } from '../preview-paid-receipt';
import { handleEcpayCallback } from '../callback';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';

const id = 'c' + 'x'.repeat(20) + 'ab01';
function setup(t: TestContext) {
  const prior = process.env;
  process.env = {
    ...prior, APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    EXTERNAL_EFFECTS_MODE: 'disabled', LINE_PREVIEW_PAID_RECEIPT: id+'@'+Date.now(),
    LINE_LIFF_ID_REFILL: '2011004252-lFGArUGj', LINE_LOGIN_CHANNEL_ID: '2011004252',
    LINE_PREVIEW_CHANNEL_ACCESS_TOKEN: 'synthetic', LINE_CHANNEL_ACCESS_TOKEN: 'forbidden',
    DATABASE_URL: 'postgresql://db.'+targets.preview.database.projectRef+'.supabase.co/postgres',
  };
  t.after(() => { process.env = prior; });
  const job = {
    id: 'one-job', entityType: 'refill_order', type: 'line.refill_paid', status: 'pending', attempts: 0,
    entityId: id, payload: { refillOrderId: id }, completedAt: null, lastError: null, lockedUntil: null,
  };
  const proof = { CustomField1: id, MerchantTradeNo: 'test', TradeNo: 'test-1', MerchantID: '3002607',
    RtnCode: '1', TradeAmt: '129', SimulatePaid: '0' };
  const payment = { provider: 'ecpay', purpose: 'refill', amount: 129, status: 'paid', paidAt: new Date(),
    merchantTradeNo: 'test', providerTradeNo: 'test-1', callbackPayload: proof };
  const order = { id, paidAt: new Date(), totalAmount: 129, merchant: { name: '好好寵物美容' },
    requestedFlavour: { name: '菜菜雞' }, customerId: 'owner', customer: { lineUserId: 'U'+'a'.repeat(32) }, payments: [payment] };
  const state = { bot: '@333huqke', matches: true, unique: true, valid: true, status: 200, claims: 0,
    reads: 0, calls: [] as string[], bodies: [] as string[], keys: [] as string[] };
  const replace = (target: object, key: string, value: unknown) => {
    const db = target as Record<string, unknown>, old = db[key]; db[key] = value;
    t.after(() => { db[key] = old; });
  };
  replace(prisma, '$transaction', async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  replace(prisma.automationJob, 'findUnique', async ({where}: any) => {
    state.reads++; assert.equal(where.jobKey,'line:refill-paid:'+id); return {...job};
  });
  replace(prisma.refillOrder, 'findUnique', async ({where}: any) => {
    assert.equal(where.id, id); assert.equal(where.customer.customerId,'furmosa-9903');
    assert.equal(where.merchantId,'merchant_haohao'); assert.equal(where.status,'paid_waiting_return');
    assert.equal(where.requestedFlavour.name,'菜菜雞'); assert.equal(where.totalAmount,129);
    return state.matches ? order : null;
  });
  replace(prisma.customer, 'findMany', async () => state.unique ? [{id:'owner'}] : [{id:'owner'},{id:'other'}]);
  replace(prisma.automationJob, 'updateMany', async ({where,data}:any) => {
    assert.equal(where.id, job.id); assert.equal(where.entityId,id); assert.equal(where.type,job.type);
    if (job.status !== where.status || job.attempts !== where.attempts) return {count:0};
    if (data.status === 'processing') {
      assert.deepEqual(where.payload.equals, job.payload); assert.equal(where.lockedUntil,null);
      state.claims++; job.attempts++; job.status = data.status;
    } else Object.assign(job,data);
    return {count:1};
  });
  t.mock.method(globalThis, 'fetch', async (url:string, init:RequestInit) => {
    state.calls.push(url);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'),'Bearer synthetic'); assert.equal(init.redirect,'error');
    if (url === 'https://api.line.me/v2/bot/info') return Response.json({basicId:state.bot});
    if (url.endsWith('message/validate/push')) {
      assert.equal('to' in JSON.parse(String(init.body)),false);
      return Response.json({}, {status:state.valid ? 200 : 400});
    }
    assert.equal(url,'https://api.line.me/v2/bot/message/push');
    state.keys.push(headers.get('x-line-retry-key') || ''); state.bodies.push(String(init.body));
    if (!state.status) throw Error('timeout');
    return Response.json({}, {status:state.status,headers:state.status===409?{'x-line-accepted-request-id':'accepted'}:{}});
  });
  return {state,job,order,payment,proof,replace};
}

test('a verified payment automatically starts one job after commit; a duplicate only acknowledges', async t => {
  const {state,job,order,payment,proof,replace} = setup(t);
  Object.assign(process.env, {
    ECPAY_MERCHANT_ID: proof.MerchantID, ECPAY_HASH_KEY: 'synthetic-key', ECPAY_HASH_IV: 'synthetic-iv',
    NEXT_PUBLIC_APP_URL: 'https://preview.example.test', FINANCIAL_LEDGER_DUAL_WRITE: '0',
  });
  const notice = {...proof,CheckMacValue:generateCheckMacValue(proof,'synthetic-key','synthetic-iv')};
  const unpaid = {...order, status:'payment_pending', paidAt:null, baseAmount:129, extraAmount:0,
    orderType:'first',deliveryMode:'first',merchantId:'merchant_haohao'};
  payment.status = 'pending';
  let enqueues = 0;
  const tx = {
    $queryRaw: async () => [],
    paymentOrder: {
      findUnique: async () => ({...payment, id:'pay', refillOrderId:id,refillOrder:unpaid}),
      findFirst: async () => null,
      updateMany: async ({data}:any) => { Object.assign(payment,data);return {count:1}; },
    },
    refillOrder: { update: async ({data}:any) => Object.assign(unpaid,data) },
    refillAuditLog: { create: async () => ({}) },
    automationJob: {upsert: async ({create}:any) => {
      assert.equal(create.jobKey,'line:refill-paid:'+id);
      assert.equal(state.calls.length,0); enqueues++; return job;
    }},
  };
  replace(prisma,'$transaction',async (fn:(db:unknown)=>unknown, options?:object) => fn(options ? tx : prisma));
  assert.equal((await handleEcpayCallback(notice)).updated,true);
  assert.equal((await handleEcpayCallback(notice)).updated,false);
  for (let n=0;n<100 && !job.completedAt;n++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(unpaid.status,'paid_waiting_return'); assert.equal(enqueues,1);
  assert.equal(job.status,'completed'); assert.equal(job.attempts,1); assert.equal(state.bodies.length,1);
});

test('two consumers and a later check produce one native paid receipt without touching checkout', async t => {
  const {job,state,order} = setup(t);
  assert.deepEqual(await inspectPreviewReceipt(),{state:'ready',attempts:0});
  assert.equal(state.calls.length,0);
  const results = await Promise.all([dispatchPreviewReceipt(id,'one-job'),dispatchPreviewReceipt(id)]);
  assert.equal(results.filter(x=>x==='accepted').length,1);
  const calls = state.calls.length;
  assert.equal(await dispatchPreviewReceipt(id),'completed');
  assert.equal(state.calls.length,calls);
  assert.deepEqual(await inspectPreviewReceipt(),{state:'completed',attempts:1});
  assert.equal(state.claims,1); assert.equal(state.bodies.length,1); assert.ok(job.completedAt);
  assert.match(state.keys[0],/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const {to,messages}=JSON.parse(state.bodies[0]);
  assert.equal(to,order.customer.lineUserId); assert.equal(messages.length,1); assert.equal(messages[0].type,'flex');
  const content = JSON.stringify(messages);
  for (const token of ['ab01','菜菜雞','NT$129','好好寵物美容','不用帶空罐','已付款，待領取','8 位序號','測試訂單'])
    assert.ok(content.includes(token));
  assert.doesNotMatch(content,/action|匯款|前往付款|https:|xxxxxxxx|已加點|已領取/);
});

test('fail closed on any other Preview, account, job, database, bot or card', async t=>{
  const {state} = setup(t);
  for (const [k,v] of Object.entries({APP_ENV:'production',VERCEL_ENV:'production',VERCEL_GIT_COMMIT_REF:'main',
    EXTERNAL_EFFECTS_MODE:'enabled',LINE_PREVIEW_CHANNEL_ACCESS_TOKEN:'',LINE_LIFF_ID_REFILL:'other',
    LINE_LOGIN_CHANNEL_ID:'wrong',LINE_PREVIEW_PAID_RECEIPT:id+'@'+(Date.now()-1900000), DATABASE_URL:'postgres://example.org/postgres'})) {
    const current=process.env[k];process.env[k]=v;
    assert.equal(await dispatchPreviewReceipt(id),'disabled',k);process.env[k]=current;
  }
  assert.equal(await dispatchPreviewReceipt('other'),'disabled');assert.equal(state.reads,0);
  assert.equal(await dispatchPreviewReceipt(id,'other'),'wrong-job');
  state.matches=false;assert.equal(await dispatchPreviewReceipt(id),'wrong-order');
  state.matches=true;state.unique=false;assert.equal(await dispatchPreviewReceipt(id),'wrong-member');
  assert.equal(state.calls.length,0);
  state.unique=true;state.bot='other';assert.equal(await dispatchPreviewReceipt(id),'wrong-bot');
  state.bot='@333huqke';state.valid=false;assert.equal(await dispatchPreviewReceipt(id),'invalid-card');
  assert.equal(state.claims,0);assert.equal(state.bodies.length,0);
});

test('incomplete and ambiguous payments or prior attempts never issue a request',async t=>{
  const {state,job,payment,proof,order}=setup(t);
  payment.status='pending';assert.equal(await dispatchPreviewReceipt(id),'wrong-payment'); payment.status='paid';
  proof.TradeAmt='99';assert.equal(await dispatchPreviewReceipt(id),'wrong-payment'); proof.TradeAmt='129';
  proof.SimulatePaid='1';assert.equal(await dispatchPreviewReceipt(id),'wrong-payment'); proof.SimulatePaid='0';
  order.payments.push(payment);assert.equal(await dispatchPreviewReceipt(id),'wrong-order');order.payments.pop();
  job.attempts=1;assert.equal(await dispatchPreviewReceipt(id),'held');job.attempts=0;
  job.payload.refillOrderId='other';assert.equal(await dispatchPreviewReceipt(id),'wrong-job');
  assert.equal(state.calls.length,0);
});

for (const status of [0,409,500]) test('no resend after delivery response '+status,async t=>{
  const {state,job}=setup(t);state.status=status;
  const accepted=status===409;
  assert.equal(await dispatchPreviewReceipt(id),accepted?'accepted':'review');
  assert.equal(await dispatchPreviewReceipt(id),accepted?'completed':'held');
  assert.equal(job.status,accepted?'completed':'manual_required');assert.equal(job.attempts,1);
  assert.equal(state.bodies.length,1);
});
