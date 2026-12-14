// Run only in a dedicated Node 24 test process from the patched checkout root.
// All network, cookie and database calls below use synthetic local state.
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
const mocks = {
  '@prisma/client':'export const Prisma = {sql:(strings,...values)=>({strings,values})}',
  '@/lib/booking/availability':'export const formatLocalDate=()=>{},formatLocalTime=()=>{}',
  '@/lib/jar-exchange/refill-flavours':'export const listActiveRefillFlavours=()=>{throw Error()}',
  '@/lib/jar-exchange/refill-plan-content':'export const REFILL_INTRO_PRODUCTS=[{name:"demo"}]',
  '@/lib/jar-exchange/customer-store-attribution':'export const resolveCustomerJarMerchantId=async c=>c.storeId',

  '@/lib/auth-secret':'import {randomBytes} from "node:crypto";const key=randomBytes(32);export const getAuthSecretKey=()=>key;',
  'next/headers':'export const cookies=async()=>globalThis.cookieStore',
  '@/lib/line/liff-config':'export const getLiffIdIfConfigured=()=>"123-refill",getLineChannelId=()=>"123"',
  'next/server':'export const NextResponse={json(body,opts){const r=Response.json(body,opts);r.cookies=globalThis.cookieStore;return r}}',
  '@/lib/prisma': 'export const prisma = globalThis.db',
};
registerHooks({resolve(id,ctx,next){
  if (Object.hasOwn(mocks,id)) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(mocks[id])};
  if(id.startsWith('@/')) id=pathToFileURL(process.cwd()+'/'+id.slice(2)).href;
  if((id.startsWith('file:')||id.startsWith('.'))&&!/\.(ts|mjs)$/.test(id)){
    const u=new URL(id+'.ts',ctx.parentURL);
    if(existsSync(u)) return {shortCircuit:true,url:u.href};
  }
  return next(id,ctx)
}});
import test from 'node:test';
import assert from 'node:assert/strict';
const member = { id:'member', customerId:'display', name:'mock', storeId:'shop' };
const original = { id:'one', customerId:'member', merchantId:'shop', requestedFlavourId:'apple',
  orderType:'first', appointmentId:null, idempotencyKey:'request', status:'draft', totalAmount:129 };
const collision = {code:'P2002',meta:{target:['idempotency_key']}};
let state;
function reset(patch={}) {
  state={ owners:[member], final:[member], store:'shop', existing:null, active:[], created:null,
    writes:[], txs:0, reads:0, error:null, winner:null, jar:true, ...patch };
}
globalThis.cookieStore={get:()=>undefined,set:()=>{}};
globalThis.fetch=async()=>Response.json({sub:'verified',exp:Math.floor(Date.now()/1000)+240});
const db = {
  customer:{
    findMany:async q=>q.select.name ? [member] : state.final,
    findUnique:async()=>({...member,storeId:state.store}),
  },
  refillFlavour:{findFirst:async()=>({id:'apple',name:'demo'})},
  refillOrder:{
    findUnique:async({where})=>{
      if ('idempotencyKey' in where) {state.reads++;return state.existing}
      const row=[state.created,state.existing,...state.active].find(r=>r?.id===where.id);
      return row && {...row,merchant:{id:row.merchantId,name:'test',merchantId:'mock'}};
    },
    findFirst:async()=>state.active[0],
    findMany:async()=>state.active,
    async create({data}){
      if(state.error){
        state.existing=state.winner;
        if(state.afterRace) Object.assign(state,state.afterRace);
        throw state.error;
      }
      state.writes.push('create');
      return state.created={...data,id:'new'};
    },
    async update({data}){return state.created={...state.created,...data}},
  },
  jarCode:{
    findFirst:async()=>state.jar?{id:'jar',code:'demo'}:null,
    async updateMany(){state.writes.push('reserve');return {count:1}},
  },
  refillAuditLog:{async create(){state.writes.push('audit')}},
  async $queryRaw(parts,...args){
    assert.deepEqual(args,['verified']);
    assert.match(parts.join('?'),/FOR SHARE/);
    return state.owners;
  },
  async $transaction(fn,opts){
    state.txs++;
    state.isolation=opts?.isolationLevel;
    const saved=state.writes.slice();
    const previous=state.created;
    try {return await fn(db)}
    catch(e){state.writes=saved;state.created=previous;throw e}
  },
};
globalThis.db=db;
const {POST}=await import('../../app/api/refill/orders/route.ts');
const {createRefillOrder}=await import('../../lib/refill/service.ts');
const input={customerId:'member',lineUserId:'verified',requestedFlavourId:'apple',
  requestedOrderType:'first',idempotencyKey:'request'};
async function submit(patch={}){
  const res=await POST({json:async()=>({...input, idToken:'demo',lineUserId:'fake',
    customerId:'fake',merchantId:'fake',amount:1,...patch})});
  const body=await res.json();
  if(!res.ok) assert.equal(body.order,undefined);
  return {...body,http:res.status};
}
for(const field of ['merchantId','requestedFlavourId','orderType','appointmentId']){
  test('same key cannot silently reuse a different '+field,async()=>{
    reset({existing:{...original,[field]:'different'}});
    assert.equal((await submit()).http,409);
    assert.deepEqual(state.writes,[]);
  });
}
test('rejects another member at service boundary, even before detail lookup',async()=>{
  reset({existing:{...original,customerId:'other'}});
  await assert.rejects(createRefillOrder(input),{status:409});
});
test('existing and active retries recheck the owner, without duplicate writes',async()=>{
  for (const patch of [{existing:original},{active:[{...original,idempotencyKey:'other'}]}]){
    reset(patch);
    const out=await submit();
    assert.equal(out.http,200);assert.equal(out.reused,true);
    assert.equal(out.order.id,'one');assert.equal(state.isolation,'Serializable');
    assert.deepEqual(state.writes,[]);
  }
});
test('ambiguous active orders are not chosen arbitrarily',async()=>{
  reset({active:[original,{...original,id:'two'}]});
  assert.equal((await submit()).http,409);
});
test('unlink, reassignment or duplicate before transaction rejects creation and reuse',async()=>{
  for(const owners of [[],[{id:'other'}],[member,{id:'other'}]]){
    for(const patch of [{},{existing:original},{active:[original]}]){
      reset({owners,...patch});
      assert.equal((await submit()).http,401);
      assert.deepEqual(state.writes,[]); assert.equal(state.reads,0);
    }
  }
});
test('a late owner change withholds the response even after a successful transaction',async()=>{
  reset({final:[]});
  assert.equal((await submit()).http,401);
  assert.deepEqual(state.writes,['create','audit']);
});
test('only an exact race winner is returned under a fresh transaction',async()=>{
  reset({error:collision,winner:original});
  const out=await submit();
  assert.equal(out.http,200);assert.equal(out.reused,true);
  assert.equal(state.txs,2);assert.deepEqual(state.writes,[]);
});
test('race rechecks owner, store and original request',async()=>{
  for(const [patch,status] of [[{afterRace:{owners:[]}},401],[{afterRace:{store:'elsewhere'}},409],
    [{winner:{...original,requestedFlavourId:'other'}},409]]){
    reset({error:collision,winner:original,...patch});
    assert.equal((await submit()).http,status);assert.deepEqual(state.writes,[]);
  }
});
test('unrelated errors must never be converted into a successful retry',async()=>{
  for(const error of [new Error('mock'),{code:'P2002',meta:{target:['other']}}]){
    reset({error,winner:original});
    await assert.rejects(createRefillOrder(input),e=>e===error);
    assert.equal(state.reads,1);
  }
  reset({error:{code:'P2034'},winner:original});
  assert.equal((await submit()).http,409);assert.equal(state.reads,1);
});
test('exchange takes one reservation, server price and one audit, retry repeats neither',async()=>{
  reset();
  const patch={requestedOrderType:'exchange'};
  const out=await submit(patch);
  assert.equal(out.http,201);assert.equal(out.order.totalAmount,99);
  state.existing=state.created;
  assert.equal((await submit(patch)).reused,true);
  assert.deepEqual(state.writes,['create','reserve','audit']);
});
test('missing jar rolls back creation and missing credentials fail before transaction',async()=>{
  reset({jar:false});
  assert.equal((await submit({idToken:''})).http,401);assert.equal(state.txs,0);
  assert.equal((await submit({requestedOrderType:'exchange'})).http,409);
  assert.deepEqual(state.writes,[]);
});
test('a missing race winner never falls through to another insert or active order',async()=>{
  reset({error:collision,afterRace:{active:[original]}});
  assert.equal((await submit()).http,409);
  assert.equal(state.txs,2);assert.deepEqual(state.writes,[]);
});
test('existing customer can retry after a withheld response without another reservation',async()=>{
  reset({final:[]});
  const body={requestedOrderType:'exchange'};
  assert.equal((await submit(body)).http,401);
  state.final=[member];state.existing=state.created;
  const out=await submit(body);
  assert.equal(out.http,200);assert.equal(out.order.totalAmount,99);
  assert.deepEqual(state.writes,['create','reserve','audit']);
});
