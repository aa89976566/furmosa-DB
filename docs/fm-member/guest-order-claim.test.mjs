import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateBindings } from './binding-ledger.mjs';
import { simulateEnrollment } from './enrollment.mjs';
import { createGuestOrderClaims } from './guest-order-claim.mjs';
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
