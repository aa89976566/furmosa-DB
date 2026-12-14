import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateBindings, resumeBindings } from './binding-ledger.mjs';
import { simulateEnrollment } from './enrollment.mjs';
import { prepareHistory } from './order-history.mjs';

const base = { shop:'test-shop', member:'member-A', subject:'line-A', customer:'910', generation:'1' };
function sample(origin='shopify', id='9007199254740993', placedAt=4) {
  const scope = {
    shop:base.shop, origin, store:origin==='partner'?'test-store':null,
    orderId:id, hqId:'internal-'+origin+'-'+id, version:'v1',
  };
  const order = {...scope, id, snapshotId:id, member:base.member, attributionVerified:true,
    deleted:false, archived:false, placedAt, cancelled:false};
  delete order.orderId;
  const evidence = {...scope, sourceVerified:true, current:true,
    ...(origin==='shopify' ? {customer:base.customer} : {member:base.member})};
  const statement = {...scope, currency:'TWD', goodsMinor:50000, shippingMinor:6000,
    discountMinor:4500, shippingDiscountMinor:0, totalMinor:51500, complete:true, verified:true, status:'pending', events:[]};
  const row={order, evidence, statement};
  if(origin==='shopify'){
    evidence.updatedAt=new Date(6).toISOString();
    row.snapshot={schemaVersion:1,order:{
      id, updated_at:evidence.updatedAt, created_at:new Date(placedAt).toISOString(),
      cancelled_at:null, currency:'TWD', financial_status:'pending', subtotal_price:'455.00',
      total_shipping_price_set:{shop_money:{amount:'60.0',currency_code:'TWD'}},
      total_discounts:'45',total_price:'515.00',
    }};
  }
  return row;
}
function settle(row, amountMinor=51500, parent=null, key=parent?'refund-1':'capture-1') {
  const s=row.statement;
  const id=s.hqId+'-'+key;
  s.events.push({id, hqId:s.hqId, orderId:s.orderId, currency:'TWD', settled:true,
    kind:parent?'refund':'capture', amountMinor, parent});
  s.status=parent ? (amountMinor===s.totalMinor?'refunded':'partially_refunded') :
    (amountMinor===s.totalMinor?'paid':'partially_paid');
  if(row.snapshot) row.snapshot.order.financial_status=s.status;
  return id;
}
function scenario(rows=[sample()]) {
  const ledger=simulateBindings(base.shop,[base],{shop:base.shop,complete:true,rows:[]});
  const session={...base, provider:'official', channel:'line', route:'member', session:'s1',
    verified:true, issuedAt:1, expiresAt:30, reference:'private-operation'};
  const batch={shop:base.shop, member:base.member, revision:'r1', complete:true, errorFree:true, rows};
  const state={session, ledger, batch, revision:'r1', time:10, reads:0, during:()=>{}};
  state.source={
    ledger, now:()=>state.time, current:()=>state.session, revision:()=>state.revision,
    async read(owner) {
      assert.deepEqual(owner,{shop:base.shop,member:base.member});
      state.reads++;
      state.during();
      return state.batch;
    },
  };
  state.authorize=()=>{
    const live=state.session, enrollment=simulateEnrollment(base.shop,state.source.ledger);
    const id=enrollment.begin(live);
    state.source.intent={...live};
    state.source.result=enrollment.advance(id,{session:live.session,subject:live.subject,now:5,
      lookup:{...base,kind:'mapped',complete:true,linkedSubject:base.subject,epoch:live.epoch},
      line:{...live}});
    assert.equal(state.source.result.kind,'return');
  };
  state.authorize();
  state.prepare=()=>prepareHistory(state.source);
  state.show=async()=> (await state.prepare())();
  state.revoke=()=>assert.equal(ledger.apply({...base, ownerVerified:true, action:'revoke',target:null,
    nonce:'revoke',issuedAt:1,expiresAt:25},10),'applied');
  return state;
}
const pending={origin:'shopify',placedAt:4,orderState:'open',paymentState:'pending',currency:'TWD',
  goodsMinor:50000, shippingMinor:6000, discountMinor:4500, totalMinor:51500,
  capturedMinor:0, refundedMinor:0, paidMinor:0};
test('unpaid order shows the original total but no payment, identifiers or private data',async()=>{
  const row=sample();
  Object.assign(row.order,{phone:'do-not-return',cost:50,token:'secret',paymentUrl:'private'});
  const x=scenario([row]);
  const before=structuredClone(x.batch);
  assert.deepEqual(await x.show(),[pending]);
  assert.deepEqual(x.batch,before);
  assert.deepEqual(x.ledger.audit(),[]);
});
for(const [name,captured,refunded,cancelled,status] of [
  ['cancel before payment',0,0,true,'pending'],['void without money',0,0,true,'voided'],
  ['paid',51500,0,false,'paid'],['cancel after capture is not a refund',51500,0,true,'paid'],
  ['partial payment',12500,0,false,'partially_paid'],
  ['partial refund',51500,12500,false,'partially_refunded'],
  ['cancel with partial refund',51500,12500,true,'partially_refunded'],
  ['full refund',51500,51500,false,'refunded'],['cancel with full refund',51500,51500,true,'refunded'],
]) test(name,async()=>{
  const r=sample();
  r.order.cancelled=cancelled;
  if(captured) {
    const p=settle(r,captured);
    if(refunded) settle(r,refunded,p);
  }
  if(status==='voided') r.statement.status=status;
  r.snapshot.order.financial_status=status;
  if(cancelled) r.snapshot.order.cancelled_at=new Date(5).toISOString();
  assert.deepEqual(await scenario([r]).show(),[{...pending,orderState:cancelled?'cancelled':'open',
    paymentState:status,capturedMinor:captured,refundedMinor:refunded,paidMinor:captured-refunded}]);
});
test('split captures, out of order events and exact retries count only once',async()=>{
  const r=sample(),a=settle(r,21500),b=settle(r,30000,null,'capture-2');
  settle(r,3456,a); settle(r,10000,b,'refund-2');
  const events=r.statement.events;
  events.push(...structuredClone(events));
  events.reverse();
  const x=scenario([r]),before=structuredClone(events);
  const answer=[{...pending,paymentState:'partially_refunded',capturedMinor:51500,refundedMinor:13456,paidMinor:38044}];
  assert.deepEqual(await x.show(),answer);
  assert.deepEqual(await x.show(),answer);
  assert.deepEqual(events,before);
});
test('four distinct original channels can share a display number, newest first',async()=>{
  const rows=['shopify','line','hq','partner'].map((origin,i)=>sample(origin,'11',i+2));
  const x=scenario(rows);
  assert.deepEqual((await x.show()).map(r=>r.origin),['partner','hq','line','shopify']);
  assert.equal(rows[0].order.origin,'shopify');
});
test('native alphanumeric order IDs are not converted to Shopify IDs',async()=>{
  assert.equal((await scenario([sample('line','ord-local')]).show())[0].origin,'line');
});
test('known empty result is distinct from missing evidence',async()=>{
  assert.deepEqual(await scenario([]).show(),[]);
});

for(const [name,change] of [
  ['logged out',x=>x.session=null],['unverified',x=>x.session.verified=false],
  ['wrong purpose',x=>x.session.route='cart'],['not LINE',x=>x.session.channel='web'],
  ['no provider',x=>delete x.session.provider],['missing session',x=>delete x.session.session],
  ['previous generation',x=>x.session.generation='0'],['stale subject',x=>x.session.subject='other'],
  ['expired at boundary',x=>x.time=30],['future login',x=>x.session.issuedAt=11],
  ['wrong customer',x=>x.session.customer='900'],['no source version',x=>x.revision=null],
  ['revoked before loading',x=>x.revoke()],
]) test(name+' prevents even the initial query',async()=>{
  const x=scenario(); change(x);
  assert.equal(await x.show(),null); assert.equal(x.reads,0);
});
for(const [name,change] of [
  ['logout',x=>x.session=null],['replacement session',x=>x.session.session='s2'],
  ['provider change',x=>x.session.provider='other'],['expired login',x=>x.time=30],
  ['clock reversal',x=>x.time=9],['new refund',x=>x.revision='r2'],
  ['revocation',x=>x.revoke()],['server shutdown',x=>x.ledger.close()],
]) test(name+' after final await hides even a prepared order',async()=>{
  const x=scenario();const release=await x.prepare();
  change(x);assert.equal(release(),null);assert.equal(x.reads,1);
});
test('in-flight revocation suppresses results',async()=>{
  const x=scenario();x.during=x.revoke;assert.equal(await x.show(),null);
});
test('failed read hides details, a clean retry loads again',async()=>{
  const x=scenario();x.during=()=>{throw Error('private source')};
  assert.equal(await x.show(),null);
  x.during=()=>{};
  assert.deepEqual(await x.show(),[pending]);assert.equal(x.reads,2);
});
test('after restart a fresh verification is required even for the same binding',async()=>{
  const x=scenario(), saved=x.ledger.close();
  x.source.ledger=resumeBindings(base.shop,saved.encoded,saved.head);
  assert.equal(await x.show(),null);assert.equal(x.reads,0);
  x.session={...x.session,epoch:x.source.ledger.epoch,session:'s2'};
  assert.equal(await x.show(),null);
  x.authorize();
  assert.deepEqual(await x.show(),[pending]);
});
for(const [name,edit] of [
  ['partial pagination',(_,b)=>b.complete=false],['field errors',(_,b)=>b.errorFree=false],
  ['wrong batch owner',(_,b)=>b.member='other'],['wrong shop',(_,b)=>b.shop='other'],
  ['snapshot changed',(_,b)=>b.revision='stale'],['missing rows',(_,b)=>delete b.rows],
  ['ambiguous duplicate order',(r,b)=>b.rows.push(structuredClone(r))],
  ['duplicate HQ mapping',(r,b)=>{const n=sample('hq','local');for(const p of Object.values(n))p.hqId=r.order.hqId;b.rows.push(n)}],
  ['duplicate original key',(r,b)=>{const n=structuredClone(r);for(const p of Object.values(n))p.hqId='another';b.rows.push(n)}],
  ['guest same contact',r=>{r.evidence.customer=null;r.order.phone=r.evidence.phone='same'}],
  ['registered later but not attributed',r=>r.order.member=null],
  ['candidate only',r=>r.order.attributionVerified=false],['deleted order',r=>r.order.deleted=true],
  ['wrong account',r=>r.evidence.customer='911'],['wrong order owner',r=>r.order.member='other'],
  ['wrong original snapshot',r=>r.order.snapshotId='42'],['unverified origin',r=>r.evidence.sourceVerified=false],
  ['old evidence',r=>r.evidence.current=false],['mixed source revision',r=>r.evidence.version='v0'],
  ['cross-channel payment',r=>r.statement.origin='line'],['wrong payment owner key',r=>r.statement.hqId='other'],
  ['other original order',r=>r.statement.orderId='42'],['incomplete statement',r=>r.statement.complete=false],
  ['unverified statement',r=>r.statement.verified=false],['currency mismatch',r=>r.statement.currency='USD'],
  ['unconfirmed cancellation',r=>delete r.order.cancelled],['missing discount',r=>delete r.statement.discountMinor],
  ['discount already deducted',r=>r.statement.goodsMinor-=4500],['floating cents',r=>r.statement.shippingMinor=0.01],
  ['unsafe sum',r=>Object.assign(r.statement,{goodsMinor:Number.MAX_SAFE_INTEGER,discountMinor:Number.MAX_SAFE_INTEGER,totalMinor:6000})],
  ['negative',r=>r.statement.discountMinor=-1],['paid without evidence',r=>r.statement.status='paid'],
  ['partial ambiguity',r=>r.statement.status='partial'],['refund without evidence',r=>r.statement.status='refunded'],
  ['partial refund with full status',r=>{settle(r,100,settle(r));r.statement.status='refunded'}],
  ['refund more than receipt',r=>settle(r,52000,settle(r))],
  ['wrong capture',r=>{settle(r);settle(r,10,'wrong')}],
  ['refund exceeds one of two captures',r=>{const a=settle(r,100);settle(r,51400,null,'b');settle(r,101,a)}],
  ['conflicting replay',r=>{settle(r);const t=r.statement.events;t.push({...t[0],amountMinor:30})}],
  ['transaction reused on a different order',(r,b)=>{const n=sample('line','second');settle(n);n.statement.events[0].id=settle(r);b.rows.push(n)}],
  ['transaction not settled',r=>{settle(r);r.statement.events[0].settled=false}],
  ['foreign capture',r=>{settle(r);r.statement.events[0].orderId='42'}],
  ['refund currency mismatch',r=>{settle(r,30,settle(r));r.statement.events[1].currency='USD'}],
  ['capture larger than order',r=>settle(r,52000)],
]) test(name+' does not disclose a partial history',async()=>{
  const r=sample(),x=scenario([sample('line','good'),r]);edit(r,x.batch);
  assert.equal(await x.show(),null);
});
for(const origin of ['line','hq','partner']) test(origin+' needs independent member evidence',async()=>{
  const r=sample(origin,'local');delete r.evidence.member;
  r.evidence.customer=base.customer;
  assert.equal(await scenario([r]).show(),null);
});
test('a partner record cannot use another store’s proof',async()=>{
  const r=sample('partner','local');r.evidence.store='different-store';
  assert.equal(await scenario([r]).show(),null);
});

for (const [name,change] of [
  ['missing return',s=>delete s.result],
  ['wrong returned reference',s=>s.result.reference='another'],
  ['checkout return',s=>s.result.route='cart'],
  ['a review result',s=>s.result.kind='review'],
  ['expired intent',s=>s.intent.expiresAt=10],
  ['changed provider',s=>s.intent.provider='another'],
  ['intent for a different member',s=>s.intent.member='another'],
]) test(name+' cannot start an order query',async()=>{
  const x=scenario();change(x.source);
  assert.equal(await x.show(),null);assert.equal(x.reads,0);
});
for (const [name,change] of [
  ['missing snapshot',r=>delete r.snapshot],
  ['wrong snapshot schema',r=>r.snapshot.schemaVersion=2],
  ['different external order',r=>r.snapshot.order.id='11'],
  ['stale source version',r=>r.evidence.updatedAt=new Date(9).toISOString()],
  ['different creation time',r=>r.snapshot.order.created_at=new Date(3).toISOString()],
  ['cancel marker mismatch',r=>r.snapshot.order.cancelled_at=new Date(5).toISOString()],
  ['status conflict',r=>r.snapshot.order.financial_status='paid'],
  ['wrong currency',r=>r.snapshot.order.currency='EUR'],
  ['wrong shipping currency',r=>r.snapshot.order.total_shipping_price_set.shop_money.currency_code='USD'],
  ['invalid precision',r=>r.snapshot.order.total_price='515.001'],
  ['non-decimal money',r=>r.snapshot.order.total_price='515e0'],
  ['negative discount',r=>r.snapshot.order.total_discounts='-45'],
  ['missing amount',r=>delete r.snapshot.order.total_discounts],
  ['wrong total',r=>r.snapshot.order.total_price='470.00'],
  ['wrong subtotal',r=>r.snapshot.order.subtotal_price='500'],
  ['wrong shipping',r=>r.snapshot.order.total_shipping_price_set.shop_money.amount='55'],
  ['conflicting discount',r=>r.snapshot.order.total_discounts='40'],
]) test('Shopify evidence rejects '+name,async()=>{
  const r=sample();change(r);
  assert.equal(await scenario([r]).show(),null);
});

function shippingOffer(){
  const r=sample();
  Object.assign(r.statement,{discountMinor:6000,shippingDiscountMinor:6000,totalMinor:50000});
  Object.assign(r.snapshot.order,{subtotal_price:'500.00',total_discounts:'60.00',total_price:'500.00'});
  return r;
}
test('original source confirms free shipping, goods subtotal is not reduced twice',async()=>{
  const row=shippingOffer();settle(row,50000);
  const [view]=await scenario([row]).show();
  assert.deepEqual(view,{...pending,discountMinor:6000,totalMinor:50000,paymentState:'paid',
    capturedMinor:50000,paidMinor:50000});
});
test('separate goods and shipping discounts reconcile to the same total',async()=>{
  const row=shippingOffer();
  row.statement.shippingDiscountMinor=1500;
  row.snapshot.order.subtotal_price='455.00';
  assert.equal((await scenario([row]).show())[0].totalMinor,50000);
});
for (const [name,edit] of [
  ['missing split',r=>delete r.statement.shippingDiscountMinor],
  ['shipping inferred from equal amounts',r=>r.statement.shippingDiscountMinor=0],
  ['shipping discount too high',r=>r.statement.shippingDiscountMinor=6001],
  ['archived',r=>r.order.archived=true],
  ['archive unknown',r=>delete r.order.archived],
  ['deletion unknown',r=>delete r.order.deleted],
  ['inconsistent owner evidence',r=>r.evidence.member='other'],
  ['version later than the read',r=>r.evidence.updatedAt=r.snapshot.order.updated_at=new Date(12).toISOString()],
  ['zeroed statement but paid at source',r=>r.snapshot.order.financial_status='paid'],
]) test('hold for review if '+name,async()=>{
  const row=shippingOffer();edit(row);assert.equal(await scenario([row]).show(),null);
});
test('confirmed zero-total order is not mistaken for a refund',async()=>{
  const r=sample();
  Object.assign(r.statement,{discountMinor:56000,shippingDiscountMinor:6000,totalMinor:0,status:'paid'});
  Object.assign(r.snapshot.order,{subtotal_price:'0',total_discounts:'560.00',total_price:'0.00',financial_status:'paid'});
  const [view]=await scenario([r]).show();
  assert.equal(view.paidMinor,0);assert.equal(view.paymentState,'paid');
});
test('a new login cannot receive a reply to an old LINE operation',async()=>{
  const x=scenario();
  const prepare=await x.prepare();
  x.session={...x.session,session:'s2',reference:'new-operation'};
  x.authorize();
  assert.equal(prepare(),null);
  assert.deepEqual(await x.show(),[pending]);
});
test('an expired operation cannot be extended by updating the in-memory expiry',async()=>{
  const x=scenario();
  x.source.intent.expiresAt=15;
  const prepare=await x.prepare();
  x.time=15;x.source.intent.expiresAt=29;
  assert.equal(prepare(),null);
});
test('partner stores with matching local IDs require separately scoped HQ keys',async()=>{
  const a=sample('partner','same'), b=structuredClone(a);
  for(const record of [b.order,b.evidence,b.statement]){
    record.store='second-location';record.hqId='separate-HQ-id';
  }
  assert.equal((await scenario([a,b]).show()).length,2);
});
test('read-only response is detached, subsequent revocation takes effect',async()=>{
  const x=scenario(),prepare=await x.prepare();
  const view=prepare();view[0].totalMinor=1;
  assert.deepEqual(prepare(),[pending]);x.revoke();assert.equal(prepare(),null);
});

test('Taiwan timestamp and UTC original are compared as instants',async()=>{
  const r=sample();r.snapshot.order.updated_at='1970-01-01T08:00:00.006+08:00';
  assert.deepEqual(await scenario([r]).show(),[pending]);
});
test('reject timestamps with no explicit zone',async()=>{
  const r=sample();r.snapshot.order.updated_at=r.evidence.updatedAt='1970-01-01T00:00:00.006';
  assert.equal(await scenario([r]).show(),null);
});
test('cent precision survives split refunds and fractional shipping',async()=>{
  const r=sample();
  Object.assign(r.statement,{goodsMinor:50001,shippingMinor:6041,discountMinor:4522,totalMinor:51520});
  Object.assign(r.snapshot.order,{subtotal_price:'454.79',total_discounts:'45.22',total_price:'515.20'});
  r.snapshot.order.total_shipping_price_set.shop_money.amount='60.41';
  const p=settle(r,51520);settle(r,7,p);settle(r,13,p,'refund-2');
  const [out]=await scenario([r]).show();
  assert.equal(out.paidMinor,51500);assert.equal(out.refundedMinor,20);
});
