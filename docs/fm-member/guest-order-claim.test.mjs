import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { simulateBindings } from './binding-ledger.mjs';
import { simulateEnrollment } from './enrollment.mjs';
import { createGuestOrderClaims, createGuestClaimStore, resumeGuestClaimStore } from './guest-order-claim.mjs';
import { prepareHistory } from './order-history.mjs';

const base={shop:'test-shop',member:'member-A',customer:'910',subject:'line-A',generation:'1'};
const locator={shop:base.shop,origin:'shopify',store:null,orderId:'guest-100',
  hqId:'hq-guest-100',version:'v1'};
function fixture() {
  const second={shop:base.shop,member:'member-B',customer:'911',subject:'line-B',generation:'1'};
  const ledger=simulateBindings(base.shop,[base,second],{shop:base.shop,complete:true,rows:[]});
  const state={time:10,session:{...base,provider:'official',channel:'line',route:'member',session:'s1',
    reference:'guest-claim',verified:true,issuedAt:1,expiresAt:30},challenge:1,during:()=>{}, proof:null};
  state.source={current:()=>state.session,now:()=>state.time,async verify(loc,owner){
    state.during();
    const sourceMethod={shopify:'shopify-account-order',line:'line-order-challenge',
      hq:'hq-order-challenge',partner:'partner-order-challenge'}[loc.origin];
    return state.proof ?? {...loc,verified:true,purpose:'original-order-owner',unique:true,current:true,
      orderMember:null,method:sourceMethod,
      customer:loc.origin==='shopify'?owner.customer:undefined,
      member:loc.origin==='shopify'?undefined:owner.member,
      challengeId:'challenge-'+state.challenge,revision:'source-v1',issuedAt:8,expiresAt:20};
  }};
  const claims=createGuestOrderClaims(base.shop,ledger,state.source);
  const guest={order:{shop:locator.shop,origin:locator.origin,store:locator.store,id:locator.orderId,
    hqId:locator.hqId,version:locator.version,member:null,attributionVerified:false},
    evidence:{...locator,sourceVerified:true,current:true,member:null,customer:null}};
  return {ledger,state,claims,guest,second};
}
const intent=(operationId='claim-1',at=locator)=>({operationId,locator:{...at}});

test('claims a guest order only after an independent original-source proof',async()=>{
  const {claims,guest,state}=fixture();
  assert.equal(claims.allows(state.session,guest.order,guest.evidence,state.time),false);
  assert.equal(await claims.claim(intent(),state.time),'applied');
  assert.equal(claims.allows(state.session,guest.order,guest.evidence,state.time),true);
  assert.match(claims.revision(locator),/^guest-claim-1-active$/);
  assert.deepEqual(claims.audit(),[{sequence:1,action:'claim',origin:'shopify',at:10}]);
});

for (const [origin,store] of [['line',null],['hq',null],['partner','partner-A']])
  test(origin+' guest proof stays scoped to its exact native order',async()=>{
    const x=fixture(), native={...locator,origin,store,orderId:'native-1',hqId:'native-hq-1'};
    const guest={order:{shop:native.shop,origin,store,id:native.orderId,hqId:native.hqId,
      version:native.version,member:null,attributionVerified:false},
      evidence:{...native,sourceVerified:true,current:true,member:null,customer:null}};
    assert.equal(await x.claims.claim(intent('native-'+origin,native),10),'applied');
    assert.equal(x.claims.allows(x.state.session,guest.order,guest.evidence,x.state.time),true);
    guest.evidence.store=origin==='partner'?'partner-B':'unexpected';
    assert.equal(x.claims.allows(x.state.session,guest.order,guest.evidence,x.state.time),false);
  });

for (const [name,proof] of [
  ['phone only',{method:'phone',phone:'0900000000'}],
  ['name only',{method:'name',name:'same-name'}],
  ['member number only',{method:'member-number',memberNumber:'member-A'}],
  ['email text only',{method:'email',email:'same@example.test'}],
]) test(name+' is never accepted as ownership proof',async()=>{
  const x=fixture();
  x.state.proof={...locator,...proof,verified:true,purpose:'original-order-owner',unique:true,
    current:true,orderMember:null,customer:base.customer,challengeId:'weak',revision:'v1',
    issuedAt:8,expiresAt:20};
  assert.equal(await x.claims.claim(intent(),10),'deny');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,x.state.time),false);
});

for (const [name,change] of [
  ['other order',p=>p.orderId='other'],['other HQ mirror',p=>p.hqId='other'],
  ['stale source',p=>p.current=false],['ambiguous source',p=>p.unique=false],
  ['wrong customer',p=>p.customer='999'],['expired proof',p=>p.expiresAt=10],
  ['already attributed',p=>p.orderMember='member-X'],['wrong source revision',p=>delete p.revision],
]) test(name+' cannot create a claim',async()=>{
  const x=fixture();
  const original=await x.state.source.verify(locator,{customer:base.customer,member:base.member});
  change(original);x.state.proof=original;
  assert.equal(await x.claims.claim(intent(),10),'deny');
});

test('operation and source challenge retries are idempotent and cannot cross orders',async()=>{
  const x=fixture();
  assert.equal(await x.claims.claim(intent('same-op'),10),'applied');
  assert.equal(await x.claims.claim(intent('same-op'),10),'duplicate');
  x.state.challenge=2;
  assert.equal(await x.claims.claim(intent('fresh-op'),10),'unchanged');
  const another={...locator,orderId:'other',hqId:'other-hq'};
  x.state.proof={...await x.state.source.verify(another,{customer:base.customer,member:base.member}),
    challengeId:'challenge-1'};
  assert.equal(await x.claims.claim(intent('cross-op',another),10),'conflict');
});

test('a second member cannot take an already claimed guest order',async()=>{
  const x=fixture();
  assert.equal(await x.claims.claim(intent(),10),'applied');
  x.state.session={...x.state.session,...x.second,session:'s2',reference:'other-claim'};
  x.state.challenge=2;
  assert.equal(await x.claims.claim(intent('claim-2'),10),'conflict');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,x.state.time),false);
});

test('account switch during verification prevents a late claim',async()=>{
  const x=fixture();
  x.state.during=()=>{x.state.session={...x.state.session,...x.second,session:'s2'};};
  assert.equal(await x.claims.claim(intent(),10),'deny');
  assert.equal(x.claims.revision(locator),null);
});

test('owner can revoke a claim; stale revisions and repeated operations cannot alter it',async()=>{
  const x=fixture();
  assert.equal(await x.claims.claim(intent(),10),'applied');
  const claimRevision=x.claims.revision(locator);
  const revoke={operationId:'revoke-1',locator,claimRevision};
  assert.equal(x.claims.revoke({...revoke,claimRevision:'stale'},11),'deny');
  assert.equal(x.claims.revoke(revoke,11),'applied');
  assert.equal(x.claims.revoke(revoke,11),'duplicate');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,x.state.time),false);
  assert.match(x.claims.revision(locator),/revoked$/);
});

test('legal LINE rebinding preserves the member right but the old account loses access',async()=>{
  const x=fixture();
  assert.equal(await x.claims.claim(intent(),10),'applied');
  const old={...x.state.session};
  const epoch=x.ledger.epoch;
  assert.equal(x.ledger.apply({...base,epoch,ownerVerified:true,action:'revoke',target:null,
    nonce:'unlink-old',issuedAt:10,expiresAt:20},11),'applied');
  const unlinked={...base,subject:null,generation:'2'};
  assert.equal(x.ledger.apply({...unlinked,epoch,ownerVerified:true,action:'link',target:'line-new',
    verifiedLine:'line-new',nonce:'link-new',issuedAt:11,expiresAt:21},12),'applied');
  x.state.time=13;
  x.state.session={...old,subject:'line-new',generation:'3',session:'s-new',reference:'new-member-entry'};
  assert.equal(x.claims.allows(old,x.guest.order,x.guest.evidence,x.state.time),false);
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,x.state.time),true);
});

function guestRow() {
  return {
    order:{...locator,id:locator.orderId,snapshotId:locator.orderId,member:null,
      attributionVerified:false,deleted:false,archived:false,placedAt:4,cancelled:false},
    evidence:{...locator,sourceVerified:true,current:true,member:null,customer:null,
      updatedAt:new Date(6).toISOString()},
    statement:{...locator,currency:'TWD',goodsMinor:50000,shippingMinor:6000,
      discountMinor:4500,shippingDiscountMinor:0,totalMinor:51500,complete:true,
      verified:true,status:'pending',events:[]},
    snapshot:{schemaVersion:1,order:{id:locator.orderId,updated_at:new Date(6).toISOString(),
      created_at:new Date(4).toISOString(),cancelled_at:null,currency:'TWD',
      financial_status:'pending',subtotal_price:'455.00',total_shipping_price_set:{
        shop_money:{amount:'60.00',currency_code:'TWD'}},total_discounts:'45.00',
      total_price:'515.00'}},
  };
}
function historyFixture(withClaim=true) {
  const x=fixture(), row=guestRow();
  const enrollment=simulateEnrollment(base.shop,x.ledger);
  const id=enrollment.begin(x.state.session);
  const result=enrollment.advance(id,{session:x.state.session.session,subject:base.subject,now:5,
    lookup:{...base,kind:'mapped',complete:true,linkedSubject:base.subject,epoch:x.ledger.epoch},
    line:{...x.state.session,epoch:x.ledger.epoch}});
  const source={ledger:x.ledger,claims:x.claims,now:()=>x.state.time,current:()=>x.state.session,
    intent:{...x.state.session},result,revision:()=>x.revision,
    async read(){return {shop:base.shop,member:base.member,revision:x.revision,
      complete:true,errorFree:true,rows:[row]};}};
  x.revision='history-r1';
  x.historySource=source;x.row=row;x.withClaim=withClaim;
  return x;
}

test('order history shows a claimed guest order without rewriting its original owner',async()=>{
  const x=historyFixture();
  assert.equal(await x.claims.claim(intent(),10),'applied');
  const before=structuredClone(x.row);
  const show=await prepareHistory(x.historySource);
  assert.equal(show()?.[0].totalMinor,51500);
  assert.deepEqual(x.row,before);
  assert.equal(x.row.order.member,null);
});

test('unclaimed guest order stays hidden and revocation invalidates an already prepared view',async()=>{
  const x=historyFixture();
  assert.equal((await prepareHistory(x.historySource))(),null);
  assert.equal(await x.claims.claim(intent(),10),'applied');
  const show=await prepareHistory(x.historySource);
  assert.equal(show()?.length,1);
  assert.equal(x.claims.revoke({operationId:'revoke',locator,
    claimRevision:x.claims.revision(locator)},11),'applied');
  assert.equal(show(),null);
});

test('a replaced claim authority cannot release a previously prepared order',async()=>{
  const x=historyFixture();
  assert.equal(await x.claims.claim(intent(),10),'applied');
  const show=await prepareHistory(x.historySource);
  x.historySource.claims=createGuestOrderClaims(base.shop,x.ledger,x.state.source);
  assert.equal(show(),null);
});

function withdraw(x,at=11) {
  x.state.time=at;
  const status=x.claims.revoke({operationId:'withdraw-1',locator,claimRevision:x.claims.revision(locator)},at);
  assert.equal(status,'applied');
}
function paidGuest() {
  const x=historyFixture();
  x.moneyVersion='settled-1';
  x.historySource.settlementRevision=()=>x.moneyVersion;
  const read=x.historySource.read;
  x.historySource.read=async owner=>({...await read(owner),settlementRevision:x.moneyVersion});
  x.row.statement.status=x.row.snapshot.order.financial_status='paid';
  x.row.statement.events.push({id:'original-payment',kind:'capture',parent:null,
    orderId:locator.orderId,hqId:locator.hqId,currency:'TWD',amountMinor:51500,settled:true});
  return x;
}
function refund(x,amount,version,at) {
  x.moneyVersion=version;
  x.state.time=at;
  const row=x.row, {events}=row.statement;
  events.unshift({...events.at(-1),id:version,kind:'refund',parent:'original-payment',amountMinor:amount});
  const sum=events.filter(e=>e.kind==='refund').reduce((n,e)=>n+e.amountMinor,0);
  row.statement.status=row.snapshot.order.financial_status=sum===51500?'refunded':'partially_refunded';
  row.evidence.updatedAt=row.snapshot.order.updated_at=new Date(at).toISOString();
}
test('late settlement invalidates old views even when the original order key is unchanged',async()=>{
  const x=paidGuest();assert.equal(await x.claims.claim(intent(),10),'applied');
  const initial=await prepareHistory(x.historySource);
  assert.equal(initial()[0].paidMinor,51500);
  refund(x,12125,'refund-1',12);
  assert.equal(initial(),null);
  const afterPartial=await prepareHistory(x.historySource);
  assert.deepEqual(afterPartial(),[{origin:'shopify',placedAt:4,orderState:'open',
    paymentState:'partially_refunded',currency:'TWD',goodsMinor:50000,shippingMinor:6000,
    discountMinor:4500,totalMinor:51500,capturedMinor:51500,refundedMinor:12125,paidMinor:39375}]);
  refund(x,39375,'refund-2',14);
  assert.equal(afterPartial(),null);
  x.row.statement.events.push({...x.row.statement.events[0]});
  const final=(await prepareHistory(x.historySource))();
  assert.equal(final[0].paymentState,'refunded');
  assert.equal(final[0].paidMinor,0);assert.equal(final[0].refundedMinor,51500);
  assert.equal(x.row.order.member,null);
});
test('a refund while loading invalidates a stale result, even before rendering',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  const read=x.historySource.read;
  x.historySource.read=async owner=>{
    const batch=structuredClone(await read(owner));
    refund(x,2500,'refund-1',12);
    return batch;
  };
  assert.equal((await prepareHistory(x.historySource))(),null);
});
for(const [name,mutate] of [
  ['source version missing',x=>delete x.historySource.settlementRevision],
  ['empty source version',x=>x.historySource.settlementRevision=()=>''],
  ['payment adapter unavailable',x=>x.historySource.settlementRevision=()=>{throw Error('private')}],
  ['snapshot version missing',x=>{const read=x.historySource.read;x.historySource.read=async owner=>{
    const batch=await read(owner);delete batch.settlementRevision;return batch;
  }}],
  ['stale payment version',x=>x.historySource.settlementRevision=()=>'other'],
]) test(name+' never exposes money',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);mutate(x);
  assert.equal((await prepareHistory(x.historySource))(),null);
});
test('a fresh read projects only the approved summary, without copying unrelated private fields',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  let touched=0;
  for(const object of [x.row.order,x.row.snapshot.order,x.row.statement.events[0]]) {
    Object.defineProperty(object,'privateNote',{enumerable:true,get(){touched++;throw Error('private')}});
  }
  const show=await prepareHistory(x.historySource), result=show();
  assert.equal(touched,0);assert.equal(result[0].paidMinor,51500);
  assert.doesNotMatch(JSON.stringify(result),/member-A|910|guest-100|original-payment|private/);
  result[0].paidMinor=123;
  assert.equal(show()[0].paidMinor,51500);
});
test('revocation followed by fresh proof does not revive an old prepared reply',async()=>{
  const x=historyFixture();await x.claims.claim(intent(),10);
  const old=await prepareHistory(x.historySource);assert.ok(old());
  withdraw(x);
  x.state.time=14;x.state.challenge=2;
  x.state.proof={...await x.state.source.verify(locator,base),issuedAt:13};
  assert.equal(await x.claims.claim(intent('new-op'),14),'applied');
  assert.equal(old(),null);assert.equal((await prepareHistory(x.historySource))().length,1);
});
test('a proof issued before revocation cannot silently renew access',async()=>{
  const x=fixture();await x.claims.claim(intent(),10);
  withdraw(x);x.state.challenge=2;x.state.time=12;
  assert.equal(await x.claims.claim(intent('delayed-claim'),12),'deny');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,12),false);
});
test('withdrawal committed while the second challenge is pending takes priority',async()=>{
  const x=fixture();await x.claims.claim(intent(),10);
  x.state.challenge=2;x.state.during=()=>withdraw(x);
  assert.equal(await x.claims.claim(intent('in-flight'),10),'deny');
  assert.match(x.claims.revision(locator),/revoked$/);
});
test('an old node cannot finish a claim after closing',async()=>{
  const x=fixture();x.state.during=()=>x.claims.close();
  assert.equal(await x.claims.claim(intent(),10),'deny');
  assert.deepEqual(x.claims.audit(),[]);
});
test('expiry while waiting for the trusted adapter is observed',async()=>{
  const x=fixture();x.state.during=()=>{x.state.time=20};
  assert.equal(await x.claims.claim(intent(),10),'deny');
});
test('two competing operations may consume an operation ID only once',async()=>{
  const x=fixture();
  const verify=x.state.source.verify;
  x.state.source.verify=async (loc,owner)=>({...await verify(loc,owner),challengeId:'p-'+loc.orderId});
  const a=intent('op-A'),b=intent('op-A',{...locator,orderId:'other',hqId:'hq-other'});
  assert.deepEqual(await Promise.all([x.claims.claim(a,10),x.claims.claim(b,10)]),['applied','conflict']);
  assert.equal(x.claims.audit().length,1);
});
test('omitted guest ownership fields are not evidence of an anonymous purchase',async()=>{
  const x=historyFixture();await x.claims.claim(intent(),10);
  delete x.row.evidence.customer;
  assert.equal((await prepareHistory(x.historySource))(),null);
});

function restart(x,saved,fresh=true) {
  const store=resumeGuestClaimStore(base.shop,saved.encoded,saved.head);
  x.claims=store.attach(x.ledger,x.state.source);
  x.historySource.claims=x.claims;
  if (fresh) {
    // Model the trusted LINE adapter creating a fresh verified login.
    x.state.session={...x.state.session,claimEpoch:store.epoch,session:x.state.session.session+'-new'};
    x.historySource.intent={...x.state.session};
    const enrollment=simulateEnrollment(base.shop,x.ledger);
    const id=enrollment.begin(x.state.session);
    x.historySource.result=enrollment.advance(id,{session:x.state.session.session,subject:base.subject,
      now:x.state.time,lookup:{...base,kind:'mapped',complete:true,linkedSubject:base.subject},
      line:{...x.state.session}});
  }
  return store;
}

test('shutdown withdraws old access; restarting alone never reauthorizes the prior login',async()=>{
  const x=historyFixture();await x.claims.claim(intent(),10);
  const old=x.claims,show=await prepareHistory(x.historySource),saved=old.close();
  assert.equal(show(),null);
  assert.equal(old.revision(locator),null);
  assert.equal(await old.claim(intent('late'),10),'deny');
  assert.throws(()=>old.close(),/closed/);
  restart(x,saved,false);
  assert.equal(await x.claims.claim(intent('fresh'),10),'deny');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,10),false);
  assert.equal((await prepareHistory(x.historySource))(),null);
});
test('active claim can be read after fresh verification, then late refunds supersede it',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  restart(x,x.claims.close());
  const old=await prepareHistory(x.historySource);
  assert.equal(old()[0].paidMinor,51500);
  refund(x,51500,'settled-back',12);
  assert.equal(old(),null);
  const updated=await prepareHistory(x.historySource);
  assert.equal(updated()[0].paidMinor,0);
  assert.equal(updated()[0].paymentState,'refunded');
});
test('two restarts retain revocation and both consumed identities, including after refund',async()=>{
  const x=paidGuest();
  await x.claims.claim(intent(),10);withdraw(x);
  const evidence=x.claims.audit(),revision=x.claims.revision(locator);
  for(let i=0;i<2;i++){
    restart(x,x.claims.close());
    assert.equal(x.claims.revision(locator),revision);
    assert.equal(await x.claims.claim(intent(),x.state.time),'duplicate');
    assert.equal(await x.claims.claim(intent('different'),x.state.time),'duplicate');
    assert.equal(x.claims.revoke({operationId:'withdraw-1',locator,claimRevision:'guest-claim-1-active'},
      x.state.time),'duplicate');
    assert.equal((await prepareHistory(x.historySource))(),null);
    assert.deepEqual(x.claims.audit(),evidence);
    if(i===0) refund(x,12000,'later',12);
  }
});
test('previously unused proof issued before withdrawal stays invalid through recovery',async()=>{
  const x=historyFixture();await x.claims.claim(intent(),10);withdraw(x);
  restart(x,x.claims.close());x.state.challenge=2;
  assert.equal(await x.claims.claim(intent('old-challenge'),11),'deny');
  x.state.time=14;
  x.state.proof={...await x.state.source.verify(locator,base),issuedAt:13,challengeId:'fresh'};
  assert.equal(await x.claims.claim(intent('new-challenge'),14),'applied');
  assert.equal(x.claims.revision(locator),'guest-claim-3-active');
  assert.equal(x.claims.revoke({operationId:'late-revoke',locator,claimRevision:'guest-claim-1-active'},15),'deny');
  assert.equal((await prepareHistory(x.historySource))().length,1);
});
test('recovery retains the original owner even after withdrawal',async()=>{
  const x=historyFixture();await x.claims.claim(intent(),10);withdraw(x);restart(x,x.claims.close());
  x.state.time=14;x.state.session={...x.state.session,...x.second,session:'other-session'};
  x.state.proof={...await x.state.source.verify(locator,x.second),challengeId:'takeover',issuedAt:13};
  assert.equal(await x.claims.claim(intent('new'),14),'conflict');
  assert.equal(x.claims.allows(x.state.session,x.guest.order,x.guest.evidence,14),false);
  assert.equal(x.claims.audit().length,2);
});
test('the journal contains no raw owner, shop, order or verification identifiers',async()=>{
  const x=fixture();await x.claims.claim(intent(),10);withdraw(x);
  const {encoded}=x.claims.close();
  for(const token of [base.shop,base.member,base.subject,locator.orderId,locator.hqId,
    'challenge-1','source-v1','claim-1','withdraw-1','"910"','guest-claim"'])
    assert.ok(!encoded.includes(token));
});
test('trusted external head rejects older files and cross-shop state',async()=>{
  const a=fixture();await a.claims.claim(intent(),10);const before=a.claims.close();
  const b=fixture();await b.claims.claim(intent(),10);withdraw(b);const after=b.claims.close();
  assert.throws(()=>resumeGuestClaimStore(base.shop,before.encoded,after.head),/untrusted/);
  assert.throws(()=>resumeGuestClaimStore('different-shop',after.encoded,after.head),/invalid/);
  assert.throws(()=>resumeGuestClaimStore(base.shop,after.encoded+' ',after.head),/untrusted/);
  assert.throws(()=>resumeGuestClaimStore(base.shop,after.encoded,null),/untrusted/);
});
for(const [name,edit] of [
  ['repeated operation',j=>j.entries.push(j.entries[0])],
  ['out of sequence',j=>j.entries.reverse()],
  ['unknown channel',j=>j.entries[0].origin='unknown'],
  ['extraneous field',j=>j.entries[0].contact='extra'],
  ['corrupt owner',j=>j.entries[0].owner='owner'],
  ['different withdrawal owner',j=>j.entries[1].owner='0'.repeat(64)],
  ['altered expected revision',j=>j.entries[1].expected='guest-claim-2-active'],
  ['late proof',j=>j.entries[0].issuedAt=12],
  ['lost proof signature',j=>delete j.entries[0].signature],
  ['unrecognized format',j=>j.version=2],
]) test('reject malformed checkpoint despite matching digest: '+name,async()=>{
  const x=fixture();await x.claims.claim(intent(),10);withdraw(x);
  const checkpoint=JSON.parse(x.claims.close().encoded);
  edit(checkpoint);
  const encoded=JSON.stringify(checkpoint),head=createHash('sha256').update(encoded).digest('hex');
  assert.throws(()=>resumeGuestClaimStore(base.shop,encoded,head),/invalid/);
});
test('two nodes sharing one store consume the proof once and see each other’s revocation',async()=>{
  const x=historyFixture(),store=createGuestClaimStore(base.shop);
  const a=store.attach(x.ledger,x.state.source),b=store.attach(x.ledger,x.state.source);
  x.historySource.claims=a;
  assert.deepEqual(await Promise.all([a.claim(intent(),10),b.claim(intent(),10)]),['applied','duplicate']);
  const display=await prepareHistory(x.historySource);assert.equal(display().length,1);
  x.claims=b;withdraw(x);
  assert.equal(display(),null);
  assert.equal(a.revision(locator),b.revision(locator));
  assert.deepEqual(a.audit(),b.audit());
  store.close();
  assert.equal(a.revision(locator),null);
  assert.throws(()=>store.attach(x.ledger,x.state.source),/invalid/);
});
test('a different Node process restores the revocation from JSON alone with an external head',async()=>{
  const x=fixture();await x.claims.claim(intent(),10);withdraw(x);const saved=x.claims.close();
  const file=new URL('./guest-order-claim.mjs',import.meta.url).href;
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {resumeGuestClaimStore} from ${JSON.stringify(file)};
    import {readFileSync} from 'node:fs';
    const [shop,locator,saved]=JSON.parse(readFileSync(0,'utf8'));
    const store=resumeGuestClaimStore(shop,saved.encoded,saved.head);
    const reader=store.attach({matches:()=>false},{current:()=>null,verify:()=>null,now:()=>12});
    console.log(JSON.stringify([reader.revision(locator),reader.audit(),reader.close().head]));
  `],{input:JSON.stringify([base.shop,locator,saved]),encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),['guest-claim-2-revoked',x.claims.audit(),saved.head]);
});

test('a projected payment from the future is never released after clock reversal',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  const read=x.historySource.read;
  x.historySource.read=async owner=>{
    x.state.time=15;
    x.row.evidence.updatedAt=x.row.snapshot.order.updated_at=new Date(15).toISOString();
    return read(owner);
  };
  const show=await prepareHistory(x.historySource);
  x.state.time=11;
  assert.equal(show(),null);
});
test('a once-unavailable settlement read requires a fresh query even after recovery',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  const show=await prepareHistory(x.historySource);
  const original=x.moneyVersion;
  x.moneyVersion=null;
  assert.equal(show(),null);
  x.moneyVersion=original;
  assert.equal(show(),null);
  assert.equal((await prepareHistory(x.historySource))()[0].paidMinor,51500);
});
test('a new original order version requires its own proof after a refund',async()=>{
  const x=paidGuest();await x.claims.claim(intent(),10);
  const old=await prepareHistory(x.historySource);
  refund(x,51500,'reversed',12);
  for(const record of [x.row.order,x.row.evidence,x.row.statement]) record.version='v2';
  assert.equal(old(),null);
  assert.equal((await prepareHistory(x.historySource))(),null);
  x.state.challenge=2;
  x.state.proof={...await x.state.source.verify({...locator,version:'v2'},base),issuedAt:12};
  assert.equal(await x.claims.claim(intent('v2-claim',{...locator,version:'v2'}),12),'applied');
  assert.equal((await prepareHistory(x.historySource))()[0].paidMinor,0);
});
test('between an awaited read and reply, an independent claim revision cannot revive hidden data',async()=>{
  const x=historyFixture();
  const show=await prepareHistory(x.historySource);
  assert.equal(show(),null);
  await x.claims.claim(intent(),10);
  assert.equal(show(),null);
  assert.equal((await prepareHistory(x.historySource))().length,1);
});
test('a mutable locator cannot switch the order while its verification is pending',async()=>{
  const x=historyFixture(),request=intent();
  x.state.during=()=>{request.locator.orderId='wrong-id';request.operationId='changed'};
  assert.equal(await x.claims.claim(request,10),'applied');
  assert.equal(x.claims.revision(request.locator),null);
  assert.equal(await x.claims.claim(intent(),10),'duplicate');
  assert.equal((await prepareHistory(x.historySource))().length,1);
});
