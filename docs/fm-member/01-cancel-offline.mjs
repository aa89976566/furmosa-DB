// Run only in a dedicated Node 24 test process from the patched checkout root.
// All network, cookie and database calls below use synthetic local state.
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {existsSync} from 'node:fs';
const mocks = {
  '@prisma/client':'export const Prisma = {sql:(strings,...values)=>({strings,values})}',
  '@/lib/booking/availability':'export const formatLocalDate=()=>{},formatLocalTime=()=>{}',
  '@/lib/jar-exchange/refill-flavours':'export const listActiveRefillFlavours=()=>{throw Error()}',
  '@/lib/jar-exchange/refill-plan-content':'export const REFILL_INTRO_PRODUCTS=[]',
  '@/lib/jar-exchange/customer-store-attribution':'export const resolveCustomerJarMerchantId=()=>{throw Error()}',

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
const A={id:'a',customerId:'demo',name:'test'}, B={id:'b'};
let state;
function reset(){
 state={owners:[A],changes:[],status:'draft',payments:[],owner:'a',txs:0,subject:'verified',failure:null,locks:[]};
}
globalThis.cookieStore={get:()=>undefined,set:()=>{}};
globalThis.fetch=async()=>Response.json({sub:state.subject,exp:Math.floor(Date.now()/1000)+240});
globalThis.db={
 customer:{findMany:async()=>[A]},
 $transaction:async(fn,opts)=>{
  state.txs++;state.opts=opts;
  if(state.failure)throw state.failure;
  const tx={
   async $queryRaw(q,...args){
    if(q.strings){state.locks.push('order');return [{id:'o'}]}
    state.locks.push('member');
    assert.match(q.join("?"), /FOR SHARE/);
    assert.deepEqual(args,['verified']);
    return state.owners
   },
   refillOrder:{
    findUnique:async()=>({id:'o',customerId:state.owner,status:state.status,payments:state.payments}),
    update:async q=>{state.changes.push('order');state.status=q.data.status;return {id:'o',status:state.status}}
   },
   jarCode:{updateMany:async()=>{state.changes.push('release');return {count:state.changes.filter(x=>x==='release').length===1?1:0}}},
   refillAuditLog:{create:async q=>{assert.equal(q.data.actorId,'a');state.changes.push('audit')}}
  };
  return fn(tx)
 }
};
const {POST}=await import('../../app/api/refill/orders/[id]/cancel/route.ts');
async function cancel(idToken='mock'){
 const r=await POST({json:async()=>({idToken,customerId:'b',lineUserId:'forged',orderId:'forged'})},{params:Promise.resolve({id:'o'})});
 return {...await r.json(),status:r.status}
}
for(const [name,owners] of [['unlinked',[]],['reassigned',[B]],['duplicate',[A,B]]]){
 test(name+' after successful login cannot cancel or release jars',async()=>{
  reset();state.owners=owners;
  const r=await cancel();
  assert.equal(r.status,401);assert.equal(r.code,'LINE_BINDING_CHANGED');assert.deepEqual(state.changes,[]);
 });
}
test('missing credentials stop before transaction',async()=>{
 reset();assert.equal((await cancel('')).status,401);assert.equal(state.txs,0)
});
test('verified owner and replay preserve one status change and one audit',async()=>{
 reset();assert.equal((await cancel()).repeated,false);const second=await cancel();
 assert.equal(second.repeated,true);assert.equal(second.releasedJarCount,0);
 assert.deepEqual(state.changes,['order','release','audit','release']);
 assert.equal(state.opts.isolationLevel,'Serializable');
 assert.deepEqual(state.locks,['member','order','member','order']);
});
test('reassignment before retry cannot release remaining locks',async()=>{
 reset();await cancel();state.owners=[B];state.changes=[];
 assert.equal((await cancel()).status,401);assert.deepEqual(state.changes,[])
});
test('other order and payment protection remain intact',async()=>{
 reset();state.owner='b';assert.equal((await cancel()).status,404);
 state.owner='a';state.payments=[{id:'p'}];assert.equal((await cancel()).status,409);
 assert.deepEqual(state.changes,[])
});
test('transaction conflict asks for fresh retry',async()=>{
 reset();state.failure={code:'P2034'};
 assert.equal((await cancel()).status,409);assert.deepEqual(state.changes,[]);
 state.failure=null;state.owners=[B];assert.equal((await cancel()).status,401)
});
