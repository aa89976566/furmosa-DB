// Run only in a dedicated Node 24 process from a disposable checkout.
// No app environment changes. No real LINE, payment builder, DB or network.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowsExternalEffects } from '../../lib/external-effects.ts';

globalThis.fetch = () => { throw Error('offline only'); };
const mocks = {
  '@prisma/client':'export const Prisma={}',
  '@/lib/refill/counted-product-stock':'export const deductLinkedRefillProductStock=()=>{throw Error()}',
  '@/lib/jar-exchange/codes':'export const normalizeJarCode=()=>{throw Error()},isValidJarCodeFormat=()=>false',
  '@/lib/jar-exchange/points':'export const getPointsBalance=()=>{throw Error()}',
  '@/lib/automation/line-jobs':'export const enqueueRefillCompletedNotification=()=>{throw Error()},safelyAttemptAutomationJob=()=>{throw Error()}',
  '@/lib/booking/availability':'export const formatLocalDate=()=>{throw Error()},formatLocalTime=()=>{throw Error()}',
  '@/lib/coupons/merchant-store-access':'export const resolveCouponStoreForMerchant=()=>{throw Error()}',
  'next/server': 'export const NextResponse=Response',
  '@/lib/prisma': 'export const prisma=globalThis.fakeDb',
  '@/lib/refill/auth-customer': 'export const requireRefillCustomer=globalThis.fakeAuth',
  '@/lib/external-effects': 'export const allowsExternalEffects=globalThis.policy',
  '@/lib/payments/ecpay/config': 'export const isEcpayCheckoutAllowed=globalThis.policy,isEcpayConfigured=()=>true',
  '@/lib/payments/ecpay/create': 'export const buildMerchantTradeNo=globalThis.trade,buildEcpayAioCheckout=globalThis.form',
};
registerHooks({resolve(id,ctx,next) {
  if (Object.hasOwn(mocks,id)) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(mocks[id])};
  if (id.startsWith('@/')) id=pathToFileURL(process.cwd()+'/'+id.slice(2)).href;
  if ((id.startsWith('file:')||id.startsWith('.'))&&!/\.(ts|mjs)$/.test(id)) {
    const url=new URL(id+'.ts',ctx.parentURL);
    if (existsSync(url)) return {shortCircuit:true,url:url.href};
  }
  return next(id,ctx);
}});

let s;
const owner={id:'member'};
const other={id:'other'};
function reset(purpose,options={}) {
  const extra=purpose==='extra_topup';
  s={owners:[owner],after:[owner],txs:[],locks:[],writes:[],forms:0,reads:0,attempts:[],
    order:{id:'order',merchantId:'shop',customerId:owner.id,status:extra?'awaiting_extra_payment':'draft',
      paidAt:extra?new Date(0):null,orderType:extra?'exchange':'first',deliveryMode:extra?'exchange':'first',
      baseAmount:extra?99:129,totalAmount:extra?99:129,extraAmount:0},
    ...options};
}
globalThis.policy=()=>s.preview ? allowsExternalEffects({APP_ENV:'preview',EXTERNAL_EFFECTS_MODE:'enabled'}) : true;
globalThis.fakeAuth=async token=>{
  if (token!=='verified') throw new RefillError('拒絕','NOT_LOGGED_IN',401);
  return {customerId:owner.id,lineUserId:'subject'};
};
globalThis.trade=prefix=>prefix+'-mock-'+s.attempts.length;
globalThis.form=({amount})=>{s.forms++;return {mock:true,amount}};
globalThis.fakeDb={
  refillOrder:{findUnique:async()=>({...s.order})},
  async $transaction(fn,options){
    s.txs.push(options?.isolationLevel);
    const before=structuredClone({writes:s.writes,order:s.order,attempts:s.attempts});
    const tx={
      async $queryRaw(parts,...args){
        const sql=parts.join('?');
        if(sql.includes('"Customer"')){
          assert.match(sql,/WHERE "lineUserId" = \?[\s\S]*LIMIT 2 FOR SHARE/);
          assert.deepEqual(args,['subject']);
          s.locks.push('member');
          return s.txs.length===1?s.owners:s.after;
        }
        assert.match(sql,/FROM "refill_orders"[\s\S]*"customer_id" = \?[\s\S]*FOR UPDATE/);
        assert.deepEqual(args,['order',owner.id]);
        s.locks.push('order');
        return s.order.customerId===owner.id?[{id:'order'}]:[];
      },
      refillOrder:{
        findUnique:async()=>{s.reads++;return {...s.order}},
        update:async({data})=>{s.writes.push('update');Object.assign(s.order,data)},
      },
      paymentOrder:{
        findMany:async()=>s.attempts,
        async create({data}){
          const record={id:'payment-'+s.attempts.length,...data};
          s.writes.push('pending');s.attempts.push(record);return record;
        },
      },
      jarCode:{findFirst:async()=>null},
      refillAuditLog:{async create({data}){s.writes.push('audit');s.audit=data}},
    };
    try {
      const result=await fn(tx);
      if (s.conflict) throw {code:'P2034'};
      return result;
    } catch (e) {Object.assign(s,before);throw e}
  },
};
const {RefillError}=await import('@/lib/refill/errors');
const {initiateRefillPayment}=await import('@/lib/refill/payment');
const routes={
  refill:(await import('../../app/api/refill/orders/[id]/payment/route.ts')).POST,
  extra_topup:(await import('../../app/api/refill/orders/[id]/extra-payment/route.ts')).POST,
};
async function send(purpose,token='verified'){
  const response=await routes[purpose]({json:async()=>({
    idToken:token,lineUserId:'spoof',customerId:'spoof',amount:1,purpose:'spoof',
  })},{params:Promise.resolve({id:'order'})});
  const body=await response.json();
  if(response.status!==200) assert.deepEqual(Object.keys(body).sort(),['code','error']);
  return {status:response.status,...body};
}
for(const purpose of Object.keys(routes)){
  const check=async(status,code)=>{
    const reply=await send(purpose);
    assert.equal(reply.status,status);assert.equal(reply.code,code);
    assert.equal(s.forms,0);assert.deepEqual(s.writes,[]);
  };
  test(purpose+' preview remains blocked before any payment DB operation',async()=>{
    reset(purpose,{preview:true});
    await check(503,'EXTERNAL_EFFECTS_DISABLED');
    assert.deepEqual(s.txs,[]);
  });
  test(purpose+' unauthenticated caller cannot supply a binding',async()=>{
    reset(purpose);
    assert.equal((await send(purpose,'')).status,401);
    assert.deepEqual(s.txs,[]);
  });
  for (const [label,owners] of [['unlinked',[]],['reassigned',[other]],['duplicate',[owner,other]]]){
    test(purpose+' '+label+' between auth and transaction',async()=>{
      reset(purpose,{owners});
      await check(401,'LINE_BINDING_CHANGED');
      assert.equal(s.reads,0);assert.deepEqual(s.locks,['member']);
    });
  }
  test(purpose+' ignores request body identity, purpose and price',async()=>{
    reset(purpose);
    const reply=await send(purpose);
    assert.equal(reply.status,200);assert.equal(reply.amount,purpose==='refill'?129:30);
    assert.equal(s.forms,1);assert.equal(s.audit.actorId,owner.id);assert.equal(s.audit.detail.purpose,purpose);
    assert.deepEqual(s.locks,['member','order','member']);
    assert.deepEqual(s.txs,['Serializable','Serializable']);
    assert.equal(s.attempts.length,1);
  });
  test(purpose+' denies foreign order',async()=>{
    reset(purpose);s.order.customerId=other.id;
    await check(404,'ORDER_NOT_FOUND');
  });
  test(purpose+' commit race rolls back and requests fresh authorization',async()=>{
    reset(purpose,{conflict:true});
    await check(409,'REFILL_RETRY');
    assert.equal(s.txs.length,1);assert.equal(s.attempts.length,0);
  });
  test(purpose+' post-commit reassignment withholds form and retains audit',async()=>{
    reset(purpose,{after:[other]});
    const reply=await send(purpose);
    assert.equal(reply.status,401);assert.equal(reply.code,'LINE_BINDING_CHANGED');
    assert.equal(s.forms,0);assert.equal(s.attempts.length,1);assert.ok(s.writes.includes('audit'));
  });
  test(purpose+' old account retry after successful attempt cannot create or reuse a payment',async()=>{
    reset(purpose);
    assert.equal((await send(purpose)).status,200);
    s.owners=s.after=[other];
    const reply=await send(purpose);
    assert.equal(reply.status,401);assert.equal(s.attempts.length,1);assert.equal(s.forms,1);
  });
}
test('missing verified subject at service boundary',async()=>{
  reset('refill');
  await assert.rejects(initiateRefillPayment({orderId:'order',customerId:owner.id}),{code:'LINE_BINDING_CHANGED'});
  assert.equal(s.reads,0);assert.deepEqual(s.writes,[]);
});
test('refill price and jar safeguards survive owner checks',async()=>{
  reset('refill');s.order.baseAmount=1;
  assert.equal((await send('refill')).code,'REFILL_PRICE_CHANGED');
  assert.deepEqual(s.writes,[]);
  reset('extra_topup');s.order.status='draft';s.order.paidAt=null;
  assert.equal((await send('refill')).code,'REFILL_JAR_RESERVATION_MISSING');
  assert.deepEqual(s.writes,[]);
});
const {initiateMerchantRefillTopup}=await import('@/lib/refill/payment');
const merchant={orderId:'order',customerId:owner.id,merchantId:'shop',actorId:'staff'};
test('merchant QR path records the merchant and can only initiate a top-up',async()=>{
  reset('extra_topup');
  const reply=await initiateMerchantRefillTopup({...merchant,purpose:'refill',actor:'customer'});
  assert.equal(reply.amount,30);assert.equal(s.audit.actorType,'merchant');
  assert.equal(s.audit.actorId,'staff');assert.equal(s.audit.detail.purpose,'extra_topup');
  assert.deepEqual(s.locks,['order']);
});
test('wrong store, missing staff and preview do not issue payment forms',async()=>{
  reset('extra_topup');
  await assert.rejects(initiateMerchantRefillTopup({...merchant,merchantId:'other'}),{code:'ORDER_NOT_FOUND'});
  await assert.rejects(initiateMerchantRefillTopup({...merchant,actorId:''}),{code:'MERCHANT_REQUIRED'});
  s.preview=true;
  await assert.rejects(initiateMerchantRefillTopup(merchant),{code:'EXTERNAL_EFFECTS_DISABLED'});
  assert.deepEqual(s.writes,[]);assert.equal(s.forms,0);
});
test('supplying merchant attributes never switches the customer branch',async()=>{
  reset('extra_topup');
  await assert.rejects(initiateRefillPayment({...merchant,actor:'merchant',purpose:'extra_topup'}),
    {code:'LINE_BINDING_CHANGED'});
  assert.deepEqual(s.writes,[]);assert.equal(s.forms,0);
});
test('base branch retains separate trade numbers for explicit authenticated retries',async()=>{
  reset('refill');
  const first=await send('refill');
  const retry=await send('refill');
  assert.equal(first.status,200);assert.equal(retry.status,200);
  assert.notEqual(first.merchantTradeNo,retry.merchantTradeNo);
  assert.equal(s.attempts.length,2);
});
const {markMissingContainer}=await import('@/lib/refill/merchant');
const topup={orderId:'order',merchantId:'shop',actorId:'staff',choice:'topup'};
test('merchant preview stops before changing the order to awaiting payment',async()=>{
  reset('extra_topup',{preview:true});s.order.status='paid_waiting_return';
  await assert.rejects(markMissingContainer(topup),{code:'EXTERNAL_EFFECTS_DISABLED'});
  assert.deepEqual(s.writes,[]);assert.equal(s.order.status,'paid_waiting_return');
});
test('merchant keep option remains independent from payment availability',async()=>{
  reset('extra_topup',{preview:true});s.order.status='paid_waiting_return';
  const reply=await markMissingContainer({...topup,choice:'keep'});
  assert.equal(reply.status,'paid_waiting_return');
  assert.equal(s.attempts.length,0);assert.equal(s.forms,0);
});
test('merchant top-up passes the authenticated store and staff to checkout',async()=>{
  reset('extra_topup');s.order.status='paid_waiting_return';
  const result=await markMissingContainer(topup);
  assert.equal(result.payment.amount,30);assert.equal(s.audit.actorId,'staff');
  assert.equal(s.audit.actorType,'merchant');assert.equal(s.forms,1);
});
