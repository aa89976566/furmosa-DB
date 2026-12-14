// Node 24.24. Pass a trusted local checkout of the member branch's docs/fm-member.
// This optional offline contract test never calls LINE, Shopify, HQ or payments.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

if (!process.argv[2]) throw Error('Supply the member docs/fm-member directory');
const memberFile = name => pathToFileURL(resolve(process.argv[2],name)).href;
const {simulateBindings}=await import(memberFile('binding-ledger.mjs'));
const {simulateEnrollment}=await import(memberFile('enrollment.mjs'));
const hooks=registerHooks({resolve(id,ctx,next) {
  return next(/^\.\/(weekly-[a-z-]+|shop-checkout-input)$/.test(id)? id+'.ts' : id,ctx);
}});
const {routeWeekly}=await import('../../lib/line/weekly-router.ts');
const {pendingAccess,pendingOwner}=await import('../../lib/line/weekly-access.ts');
hooks.deregister();

const base={shop:'mock-shop',member:'mock-member',customer:'83',subject:'mock-old',generation:'1'};
const refresh='jd=weekly_refresh';
const choices=json=>[...json.matchAll(/jd=weekly_pending&rev=[a-f0-9]{64}/g)].map(m=>m[0]);
const hidden=json=>assert.doesNotMatch(json,/NT\$|weekly_pending|待付/);
function fixture(){
  const {shop}=base;
  const ledger=simulateBindings(shop,[base],{shop,complete:true,rows:[]});
  const enrollment=simulateEnrollment(shop,ledger);
  function rebind(from=base,target='mock-new'){
    assert.equal(ledger.apply({...from,action:target?'link':'revoke',ownerVerified:true,
      verifiedLine:target,target,nonce:'proof-'+from.generation,issuedAt:1,expiresAt:90},10),'applied');
    return {...from,subject:target,generation:String(Number(from.generation)+1)};
  }
  function login(binding=base){
    const {subject,generation}=binding;
    const session='mock-session-'+generation, reference='mock-ref-'+generation;
    const intent={...binding,session,reference,route:'member',provider:'mock-provider',
      channel:'line',issuedAt:1,expiresAt:50};
    const id=enrollment.begin(intent);
    const line={shop,subject,generation,session,verified:true,expiresAt:60};
    const result=enrollment.advance(id,{session,now:5,subject,line,lookup:{...binding,
      complete:true,kind:'mapped',linkedSubject:subject}});
    assert.deepEqual(result,{kind:'return',route:'member',reference});
    const auth={...intent,verified:true};
    const ownerKey=pendingOwner(auth);
    const rows=['801','802'].map((orderId,i)=>{
      const dueMinor=i?64000:51000;
      return {
        order:{id:orderId,snapshotId:orderId,shop,member:base.member,attributionVerified:true},
        evidence:{orderId,customer:base.customer,shop,current:true,sourceVerified:true},
        attempt:{id:orderId,generation,ownerKey,active:true,status:'unpaid',createdAt:i+1,
          currency:'TWD',dueMinor,payment:{id:'mock-pay-'+generation+'-'+i,ownerKey,orderId,dueMinor,
            status:'ready',expiresAt:45,nonce:(i+1).toString().repeat(64)}}
      };
    });
    const state={auth,now:10,rows,reads:0,after:()=>{},intent,result};
    async function send(value=refresh){
      const pending=pendingAccess({intent,result,ledger,current:()=>state.auth,now:()=>state.now,
        read:async()=>{state.reads++;state.after();return state.rows;}});
      let fallback=false;
      const unexpected=()=>{fallback=true;throw Error('unexpected cart fallback')};
      const out=await routeWeekly({type:'postback',value},{pending,ownerKey,weeklyCart:true,
        eventId:'mock-event',run:unexpected,reload:unexpected});
      assert.equal(fallback,false);
      assert.equal(out?.type,'flex');
      const json=JSON.stringify(out);
      assert.doesNotMatch(json,/mock-|shop_pay_transfer|"uri"/);
      return json;
    }
    return {state,send};
  }
  return {ledger,rebind,login};
}

test('new verification and separately authorized attempts recover both original orders',async()=>{
  const f=fixture(),old=f.login(),menu=await old.send();
  assert.doesNotMatch(menu,/NT\$/);
  const keys=choices(menu);
  assert.equal(keys.length,2);
  assert.match(await old.send(keys[0]),/NT\$640/);
  const original=structuredClone(old.state.rows);
  const next=f.login(f.rebind());
  hidden(await old.send(keys[0]));
  hidden(await old.send('jd=shop_checkout'));
  hidden(await next.send(keys[0]));
  const fresh=choices(await next.send());
  assert.equal(fresh.length,2);
  assert.match(await next.send(fresh[1]),/NT\$510/);
  next.state.rows[0].attempt=original[0].attempt;
  hidden(await next.send());
  assert.deepEqual(old.state.rows,original);
});
test('same LINE account linked again does not revive old cards',async()=>{
  const f=fixture(),old=f.login(),[key]=choices(await old.send());
  const back=f.rebind(f.rebind(base,null),base.subject);
  hidden(await old.send(key));
  const current=f.login(back);
  hidden(await current.send(key));
  assert.equal(choices(await current.send()).length,2);
});
for(const [name,change] of Object.entries({
  rebind:f=>f.rebind(),revoke:f=>f.rebind(base,null),closed:f=>f.ledger.close(),
  expired:(_,s)=>s.now=50,clock:(_,s)=>s.now=9,logout:(_,s)=>s.auth=null,
  session:(_,s)=>s.auth.session='other',provider:(_,s)=>s.auth.provider='other',
  reference:(_,s)=>s.auth.reference='other',unverified:(_,s)=>s.auth.verified=false,
  guest:(_,s)=>s.rows[0].evidence.customer=null,conflict:(_,s)=>s.rows[0].evidence.customer='84',
  stale:(_,s)=>s.rows[0].evidence.current=false,candidate:(_,s)=>s.rows[0].order.attributionVerified=false,
  mismatch:(_,s)=>s.rows[0].attempt.id='802',snapshot:(_,s)=>s.rows[0].order.snapshotId='802',
  failure:()=>{throw Error('mock-failure')}
})){
  test('deny entire response if lookup changes — '+name,async()=>{
    const f=fixture(),{state,send}=f.login(),keys=choices(await send());
    assert.equal(keys.length,2);
    state.after=()=>change(f,state);
    hidden(await send(keys[0]));
    assert.equal(state.reads,2);
  });
}
for(const [name,change] of Object.entries({
  route:s=>s.result.route='refill',reference:s=>s.result.reference='other',
  interrupted:s=>s.result.kind='restart',web:s=>s.intent.channel='web',
  missing:s=>s.auth=null,expired:s=>s.now=50,subject:s=>s.auth.subject='other',
  member:s=>s.auth.member='other',customer:s=>s.auth.customer='84'
})){
  test('no lookup for invalid return — '+name,async()=>{
    const {state,send}=fixture().login();
    change(state);
    hidden(await send());
    assert.equal(state.reads,0);
  });
}
test('temporary lookup errors are retryable without switching to cart or revealing price',async()=>{
  const {state,send}=fixture().login();
  const [key]=choices(await send());
  state.after=()=>{throw Error('mock-timeout')};
  const notice=await send(key);
  hidden(notice);
  assert.match(notice,/暫時無法查詢訂單/);
  assert.match(notice,/jd=weekly_refresh/);
  state.after=()=>{};
  assert.equal(choices(await send()).length,2);
});

test('transfer report stays private on mid-read rebind, including a later retry',async()=>{
  const f=fixture(),{state,send}=f.login();
  const row=state.rows[0].attempt;
  row.payment.status='transfer';
  row.payment.transferReport={verified:true,ownerKey:row.ownerKey,generation:row.generation,
    paymentId:row.payment.id,orderId:row.id,receivedAt:8};
  const menu=await send('jd=weekly_pending&transfers=1');
  const keys=choices(menu);
  assert.equal(keys.length,1);
  assert.match(await send(keys[0]),/待人工核帳/);
  state.after=()=>f.rebind();
  for(const input of [keys[0],refresh,'jd=shop_pay_transfer&id='+row.payment.id]){
    const reply=await send(input);
    hidden(reply);
    assert.doesNotMatch(reply,/核帳|已選擇轉帳|轉帳進度/);
    assert.match(reply,/重新驗證會員身分/);
  }
  assert.equal(state.reads,3);
});
