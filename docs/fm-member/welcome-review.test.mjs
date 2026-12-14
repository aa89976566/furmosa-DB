import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';
import {createGuestOrderClaims} from './guest-order-claim.mjs';
import {prepareWelcomeReview} from './welcome-review.mjs';

const base={shop:'demo-shop',member:'private-member',subject:'private-line',generation:'1',customer:'123'};
function row(origin='line',status='paid',cancelled=false) {
  const scope={shop:base.shop,origin,store:origin==='partner'?'store-A':null,
    orderId:'921',hqId:'mirror-'+origin,version:'v1'};
  const order={...scope,id:'921',snapshotId:'921',member:base.member,attributionVerified:true,
    deleted:false,archived:false,placedAt:4,cancelled};
  const evidence={...scope,sourceVerified:true,current:true,member:base.member,
    customer:base.customer,updatedAt:new Date(7).toISOString()};
  const events=[];
  const id='receipt-'+origin;
  const receipt={hqId:scope.hqId,orderId:'921',currency:'TWD',settled:true};
  if(!['pending','voided'].includes(status))
    events.push({...receipt,id,kind:'capture',parent:null,amountMinor:status==='partially_paid'?1000:24000});
  if(status.includes('refunded'))
    events.push({...receipt,id:'refund-'+origin,kind:'refund',parent:id,amountMinor:status==='refunded'?24000:1500});
  const statement={...scope,currency:'TWD',goodsMinor:24000,shippingMinor:0,shippingDiscountMinor:0,
    discountMinor:0,totalMinor:24000,complete:true,verified:true,status,events};
  const snapshot={schemaVersion:1,order:{id:'921',updated_at:evidence.updatedAt,
    created_at:new Date(4).toISOString(),cancelled_at:cancelled?new Date(5).toISOString():null,
    currency:'TWD',financial_status:status,subtotal_price:'240',total_discounts:'0',total_price:'240',
    total_shipping_price_set:{shop_money:{amount:'0',currency_code:'TWD'}}}};
  return {order,evidence,statement,snapshot};
}

function fixture(rows=[]) {
  const ledger=simulateBindings(base.shop,[base],{shop:base.shop,complete:true,rows:[]});
  const session={...base,provider:'official',channel:'line',route:'member',session:'private-session',
    reference:'return-here',verified:true,issuedAt:1,expiresAt:60};
  const enrollment=simulateEnrollment(base.shop,ledger);
  const result=enrollment.advance(enrollment.begin(session),{session:session.session,subject:base.subject,
    now:5,lookup:{...base,kind:'mapped',complete:true,linkedSubject:base.subject,epoch:ledger.epoch},line:{...session}});
  assert.equal(result.kind,'return');
  const product={active:true,discountClass:'PRODUCT',
    combinesWith:{orderDiscounts:false,productDiscounts:true,shippingDiscounts:true}};
  const facts={shop:base.shop,member:base.member,customer:base.customer,revision:'promo-1',
    historyRevision:'order-1',verified:true,expiresAt:40,code:'FMMEMBER90',oncePerCustomer:true,
    inSegment:true,redemptions:0,coverage:{shopify:true,line:true,hq:true,partner:true,guests:true},
    offers:{welcome:{...product,combinesWith:{orderDiscounts:false,productDiscounts:false,shippingDiscounts:false}},
      five:structuredClone(product),christmas:structuredClone(product),shipping:{...product,discountClass:'SHIPPING'},
      weekly:{...product,active:false}}};
  const x={rows,session,ledger,time:10,facts,orders:'order-1',promo:'promo-1',payments:'payment-1',
    reads:0,during:()=>{},duringOrder:()=>{}};
  const source={ledger,now:()=>x.time,current:()=>x.session,intent:{...session},result,
    revision:()=>x.orders,settlementRevision:()=>x.payments,
    async read(){
      x.duringOrder();
      return {shop:base.shop,member:base.member,complete:true,errorFree:true,rows,
        revision:'order-1',settlementRevision:'payment-1'};
    },
    offerRevision:()=>x.promo,
    async readOffer(owner){
      assert.deepEqual(owner,{shop:base.shop,member:base.member,customer:base.customer});
      x.reads++; x.during(); return x.facts;
    }};
  x.source=source;
  x.prepare=()=>prepareWelcomeReview(source);
  x.show=async()=> (await x.prepare())();
  return x;
}

test('no prior orders is distinct from a coupon approval',async()=>{
  const x=fixture(); const before=structuredClone(x.facts);
  assert.deepEqual(await x.show(),{
    audience:'unused-in-segment',shopifyHistory:'none',allHistory:'none',reviewReturns:false,
    combinations:{welcomeFive:'blocked',welcomeChristmas:'blocked',welcomeShipping:'blocked',
      welcomeWeekly:'inactive',fiveChristmas:'configuration-only'},
    card:{title:'新會員加入禮',detail:'指定商品優惠以結帳結果為準'}});
  assert.deepEqual(x.facts,before);
  assert.deepEqual(x.ledger.audit(),[]);
});

for(const origin of ['shopify','line','hq','partner'])
  test(origin+' repeat buyer may still be in the store segment',async()=>{
    const r=await fixture([row(origin)]).show();
    assert.equal(r.audience,'unused-in-segment');
    assert.equal(r.shopifyHistory,origin==='shopify'?'paid':'none');
    assert.equal(r.allHistory,'paid');assert.equal(r.card,null);
    assert.doesNotMatch(JSON.stringify(r),/首購|可領|可用|private-|mirror-|921|24000|FMMEMBER90/);
  });
test('separate channels may have the same number without merging ownership',async()=>{
  const r=await fixture([row('shopify'),row('line','refunded')]).show();
  assert.equal(r.allHistory,'paid'); assert.equal(r.reviewReturns,true);
});
for(const [state,cancelled,after] of [['pending',false,false],['partially_paid',false,false],
  ['voided',false,true],['paid',true,true],['partially_refunded',false,true],['refunded',false,true],
  ['refunded',true,true],['pending',true,true]])
  test(state+' cancelled='+cancelled+' is never treated as empty history or automatic restoration',async()=>{
    const x=fixture([row('shopify',state,cancelled)]);x.facts.redemptions=1;
    const r=await x.show();
    assert.equal(r.allHistory,'review');assert.equal(r.reviewReturns,after);
    assert.equal(r.audience,'redeemed');assert.equal(r.card,null);
  });
for(const key of ['guests','shopify','line','hq','partner'])
  test('missing '+key+' coverage is not first purchase',async()=>{
    const x=fixture();delete x.facts.coverage[key];const r=await x.show();
    assert.equal(r.allHistory,'unknown');
    assert.equal(r.shopifyHistory,['guests','shopify'].includes(key)?'unknown':'none');
    assert.equal(r.card,null);
  });
for (const [label,change,reason] of [
  ['already redeemed',f=>f.redemptions=1,'redeemed'],
  ['not in segment',f=>f.inSegment=false,'outside-segment'],
  ['unknown audience',f=>f.inSegment=null,'unknown'],
  ['unknown redemption',f=>f.redemptions=null,'unknown'],
  ['negative count',f=>f.redemptions=-1,'unknown'],
  ['changed policy',f=>f.oncePerCustomer=false,'unknown'],
  ['inactive',f=>f.offers.welcome.active=false,'inactive'],
  ['wrong offer kind',f=>f.offers.welcome.discountClass='ORDER','unknown'],
]) test(label+' cannot produce a welcome card',async()=>{
  const x=fixture();change(x.facts);const r=await x.show();
  assert.equal(r.audience,reason);assert.equal(r.card,null);
});

test('guest order counts only with a live original-source proof',async()=>{
  const r=row('line'), x=fixture([r]);
  Object.assign(r.order,{member:null,attributionVerified:false});
  Object.assign(r.evidence,{member:null,customer:null});
  const locator={shop:base.shop,origin:'line',store:null,orderId:r.order.id,hqId:r.order.hqId,version:'v1'};
  const claims=createGuestOrderClaims(base.shop,x.ledger,{current:x.source.current,now:x.source.now,
    async verify(loc,owner){
      return {...loc,verified:true,purpose:'original-order-owner',unique:true,current:true,orderMember:null,
        method:'line-order-challenge',member:owner.member,challengeId:'verify',revision:'proof',issuedAt:8,expiresAt:30};
    }});
  x.source.claims=claims;
  assert.equal(await x.show(),null);assert.equal(x.reads,0);
  assert.equal(await claims.claim({operationId:'prove',locator},10),'applied');
  const release=await x.prepare();assert.equal(release().allHistory,'paid');
  assert.equal(r.order.member,null);
  assert.equal(claims.revoke({operationId:'withdraw',locator,claimRevision:claims.revision(locator)},11),'applied');
  assert.equal(release(),null);
});
for (const [label,change] of [
  ['unverified',x=>x.session.verified=false],['wrong binding',x=>x.session.generation='old'],
  ['unowned order',x=>x.rows[0].order.member='other'],['duplicated',x=>x.rows.push(row())],
  ['missing receipt',x=>x.rows[0].statement.events=[]],['wrong member route',x=>x.session.route='cart'],
  ['stale order read',x=>x.duringOrder=()=>x.orders='order-2'],
]) test(label+' denies an independent offer query',async()=>{
  const x=fixture([row()]);change(x);assert.equal(await x.show(),null);assert.equal(x.reads,0);
});
for (const [label,change] of [
  ['wrong shop',f=>f.shop='other'],['wrong member',f=>f.member='other'],
  ['wrong customer',f=>f.customer='456'],['wrong code',f=>f.code='other'],
  ['wrong snapshot',f=>f.revision='promo-2'],['wrong history revision',f=>f.historyRevision='order-0'],
  ['untrusted',f=>f.verified=false],['expired',f=>f.expiresAt=10],
]) test(label+' offer evidence is withheld',async()=>{
  const x=fixture();change(x.facts);assert.equal(await x.show(),null);
});
for(const [label,change] of [
  ['late refund',x=>x.payments='payment-2'],['late guest',x=>x.orders='order-2'],
  ['coupon used',x=>x.promo='promo-2'],['session changed',x=>x.session.session='new'],
  ['former account',x=>x.session.subject='new'],['expired offer',x=>x.time=40],
  ['clock rollback',x=>x.time=9],['offer outage',x=>x.source.offerRevision=()=>{throw Error('offline');}],
]) test(label+' during or after a read invalidates the response permanently',async()=>{
  const x=fixture();x.during=()=>change(x);assert.equal(await x.show(),null);
  const y=fixture(),release=await y.prepare();change(y);assert.equal(release(),null);
  y.promo='promo-1';y.orders='order-1';y.payments='payment-1';y.time=10;
  assert.equal(release(),null);
});
test('a failed offer lookup never produces a default coupon',async()=>{
  const x=fixture();x.source.readOffer=async()=>{throw Error('down');};
  assert.equal(await x.show(),null);
});
test('combining needs both flags, the right class and active evidence',async()=>{
  const x=fixture(), {offers}=x.facts;
  offers.welcome.combinesWith.productDiscounts=true;
  offers.five.combinesWith.productDiscounts=false;
  delete offers.weekly;offers.welcome.combinesWith.shippingDiscounts=true;
  offers.shipping.combinesWith.productDiscounts=false;
  assert.deepEqual((await x.show()).combinations,{
    welcomeFive:'blocked',welcomeChristmas:'configuration-only',welcomeShipping:'blocked',
    welcomeWeekly:'unknown',fiveChristmas:'blocked'});
  delete offers.christmas.combinesWith.productDiscounts;
  assert.equal((await x.show()).combinations.welcomeChristmas,'unknown');
});
test('continually incomplete or refunded history does not advertise an offer',async()=>{
  for (const status of ['pending','partially_refunded','refunded']) {
    const x=fixture([row('line',status)]);
    assert.equal((await x.show()).card,null);
  }
});
test('source changes without a new revision and UI edits cannot mutate a prepared result',async()=>{
  const x=fixture(),release=await x.prepare();const v=release();
  v.card.detail='free'; v.combinations.welcomeFive='yes'; x.facts.inSegment=false;
  assert.equal(release().combinations.welcomeFive,'blocked');
  assert.equal(release().card.detail,'指定商品優惠以結帳結果為準');
  assert.equal(release().audience,'unused-in-segment');
});

test('old audience evidence cannot survive a late change to a confirmed guest claim',async()=>{
  const x=fixture();x.during=()=>x.orders='claim-updated';
  assert.equal(await x.show(),null);
});
test('a replaced authority cannot release the old snapshot even with matching revision',async()=>{
  const x=fixture(),release=await x.prepare();
  x.source.readOffer=async()=>x.facts;
  assert.equal(release(),null);
});
test('a fresh query after redemption suppresses the previously visible preview',async()=>{
  const x=fixture(),release=await x.prepare();
  assert.ok(release().card);
  x.promo=x.facts.revision='promo-2';x.facts.redemptions=1;
  assert.equal(release(),null);
  const updated=await x.show();
  assert.equal(updated.audience,'redeemed');assert.equal(updated.card,null);
});
