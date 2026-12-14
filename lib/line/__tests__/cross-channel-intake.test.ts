import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrossChannelIntake, type IntakeCreate } from '../cross-channel-intake.ts';

const h='a'.repeat(64);
function input(change:Partial<IntakeCreate>={}):IntakeCreate {
  return {source:'shopify',store:'demo.myshopify.com',sourceOrderId:'1001',eventId:'evt-1',
    sourceSequence:1,payloadHash:h,transportVerified:true,payment:'unpaid',currency:'TWD',
    totalMinor:51000,...change};
}

test('unpaid Shopify create is saved as NEW instead of being skipped',()=>{
  const s=createCrossChannelIntake(); assert.deepEqual(s.ingest(input()),{created:true,disposition:'saved'});
  const row=s.inspect(input()); assert.equal(row?.omsStatus,'NEW');
  assert.deepEqual(row?.issues,['ORDER_CHANGED','PAYMENT_PENDING']);
});
test('paid LINE create is still NEW and never auto-ready',()=>{
  const s=createCrossChannelIntake(); const x=input({source:'line',store:'official-account',
    sourceOrderId:'checkout-1',payment:'paid'}); s.ingest(x);
  assert.equal(s.inspect(x)?.omsStatus,'NEW'); assert.deepEqual(s.inspect(x)?.issues,['ORDER_CHANGED']);
});
test('same delivery is idempotent',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.deepEqual(s.ingest(input()),{created:false,disposition:'duplicate'});
  assert.deepEqual(s.summary(),{orders:1,events:1});
});
test('event id reuse with different content conflicts without overwriting',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.ingest(input({payloadHash:'b'.repeat(64)})).disposition,'conflict');
  assert.equal(s.inspect(input())?.payloadHash,h); assert.deepEqual(s.summary(),{orders:1,events:1});
});
test('different event with identical source snapshot is a duplicate order',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.ingest(input({eventId:'evt-2'})).disposition,'duplicate');
  assert.deepEqual(s.summary(),{orders:1,events:2});
});
test('newer source version updates the same origin order only',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.deepEqual(s.ingest(input({eventId:'evt-2',sourceSequence:2,payloadHash:'b'.repeat(64),payment:'paid'})),
    {created:false,disposition:'saved'});
  const row=s.inspect(input()); assert.equal(row?.sourceSequence,2); assert.equal(row?.payment,'paid');
});
test('older source version is stale and cannot overwrite',()=>{
  const s=createCrossChannelIntake(); s.ingest(input({sourceSequence:2}));
  assert.equal(s.ingest(input({eventId:'old',sourceSequence:1,payloadHash:'b'.repeat(64)})).disposition,'stale');
  assert.equal(s.inspect(input())?.sourceSequence,2);
});
test('same source version with different snapshot conflicts',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.ingest(input({eventId:'evt-2',payloadHash:'b'.repeat(64)})).disposition,'conflict');
  assert.equal(s.inspect(input())?.payloadHash,h);
});
test('Shopify and LINE same textual order id remain separate',()=>{
  const s=createCrossChannelIntake(), a=input(), b=input({source:'line',store:'official-account'});
  s.ingest(a); s.ingest(b); assert.deepEqual(s.summary(),{orders:2,events:2});
  assert.equal(s.inspect(a)?.source,'shopify'); assert.equal(s.inspect(b)?.source,'line');
});
test('same source order id in different stores remains separate',()=>{
  const s=createCrossChannelIntake(); s.ingest(input()); s.ingest(input({store:'other.myshopify.com'}));
  assert.equal(s.summary().orders,2);
});
test('contact-like fields cannot participate in identity or merging',()=>{
  const s=createCrossChannelIntake();
  assert.equal(s.ingest({...input(),phone:'0900000000'}).disposition,'invalid');
  assert.deepEqual(s.summary(),{orders:0,events:0});
});
test('unverified transport cannot create an HQ shell',()=>{
  const s=createCrossChannelIntake();
  assert.equal(s.ingest({...input(),transportVerified:false}).disposition,'invalid');
  assert.deepEqual(s.summary(),{orders:0,events:0});
});
test('invalid source keys and hashes fail closed',()=>{
  for(const x of [input({store:''}),input({sourceOrderId:' x '}),input({eventId:''}),input({payloadHash:'x'})]) {
    const s=createCrossChannelIntake(); assert.equal(s.ingest(x).disposition,'invalid');
    assert.equal(s.summary().orders,0);
  }
});
test('non-TWD order is saved but blocked for currency review',()=>{
  const s=createCrossChannelIntake(); const x=input({currency:'USD'}); s.ingest(x);
  assert.ok(s.inspect(x)?.issues.includes('CURRENCY_REVIEW'));
});
test('missing trusted amount is saved but blocked for amount review',()=>{
  const s=createCrossChannelIntake(); const x=input({totalMinor:null}); s.ingest(x);
  assert.ok(s.inspect(x)?.issues.includes('AMOUNT_REVIEW'));
});
test('partial and refunded states remain blocking source facts',()=>{
  for(const payment of ['partial','refunded'] as const) {
    const s=createCrossChannelIntake(); const x=input({payment}); s.ingest(x);
    assert.ok(s.inspect(x)?.issues.includes(payment==='partial'?'PAYMENT_PARTIAL':'PAYMENT_REFUNDED'));
    assert.equal(s.inspect(x)?.omsStatus,'NEW');
  }
});
test('negative, fractional and unsafe source numbers are rejected',()=>{
  for(const x of [input({sourceSequence:-1}),input({sourceSequence:1.5}),input({totalMinor:-1}),
    input({totalMinor:1.5}),input({sourceSequence:Number.MAX_SAFE_INTEGER+1})]) {
    const s=createCrossChannelIntake(); assert.equal(s.ingest(x).disposition,'invalid');
  }
});
test('inspect returns a copy and cannot mutate stored review state',()=>{
  const s=createCrossChannelIntake(); s.ingest(input()); const row=s.inspect(input());
  if(row) (row as {payment:string}).payment='paid';
  assert.equal(s.inspect(input())?.payment,'unpaid');
});
test('public results and summaries do not expose raw source identifiers',()=>{
  const s=createCrossChannelIntake(); const result=s.ingest(input()); const summary=s.summary();
  assert.doesNotMatch(JSON.stringify({result,summary}),/1001|demo|evt-1|090/);
});

for (const change of [{payment:'paid' as const},{currency:'USD'},{totalMinor:100}]) {
  test('equal version must also agree on '+Object.keys(change)[0],()=>{
    const s=createCrossChannelIntake(); s.ingest(input());
    const changed=input({...change,eventId:'other'});
    assert.equal(s.ingest(changed).disposition,'conflict');
    assert.equal(s.ingest(changed).disposition,'conflict');
    assert.equal(s.inspect(input())?.payment,'unpaid');
  });
}

// Amounts below are authoritative cumulative minor units, never deltas.
function payment(change:Record<string,unknown>={}) {
  const {payment:status,...scope}=input();
  assert.equal(status,'unpaid');
  return {...scope,eventId:'receive',topic:'capture',sourceSequence:2,payloadHash:'b'.repeat(64),
    complete:true,capturedMinor:51000,refundedMinor:0,...change};
}
function refund(change:Record<string,unknown>={}) {
  return payment({eventId:'return',topic:'refund',sourceSequence:3,payloadHash:'c'.repeat(64),
    refundedMinor:11000,...change});
}
for(const source of ['shopify','line'] as const) {
  test(source+' requires create even for earlier verified capture and refund deliveries',()=>{
    const s=createCrossChannelIntake();
    for(const ev of [payment({source}),refund({source})])
      assert.deepEqual(s.settle(ev),{created:false,disposition:'awaiting-create'});
    assert.equal(s.inspect(input({source})),null); assert.equal(s.summary().orders,0);
    assert.equal(s.settle(payment({source,capturedMinor:10})).disposition,'conflict');
    s.ingest(input({source}));
    assert.equal(s.settle(payment({source})).disposition,'saved');
    assert.equal(s.settle(refund({source})).disposition,'saved');
    assert.equal(s.inspect(input({source}))?.settlement?.paidMinor,40000);
  });
  test(source+' partial receipt, full payment and returns remain blocked in NEW',()=>{
    const s=createCrossChannelIntake(), seed=input({source}); s.ingest(seed);
    for(const [event,net,flag] of [
      [payment({source,capturedMinor:6000}),6000,'PAYMENT_PARTIAL'],
      [payment({source,sourceSequence:3,eventId:'second'}),51000,'ORDER_CHANGED'],
      [refund({source,sourceSequence:4}),40000,'PAYMENT_PARTIALLY_REFUNDED'],
      [refund({source,sourceSequence:5,eventId:'rest',refundedMinor:51000}),0,'PAYMENT_REFUNDED'],
    ] as const) {
      assert.deepEqual(s.settle(event),{created:false,disposition:'saved'});
      assert.equal(s.settle(event).disposition,'duplicate');
      const row=s.inspect(seed);
      assert.equal(row?.settlement?.paidMinor,net); assert.equal(row?.omsStatus,'NEW');
      assert.ok(row?.issues.includes(flag)); assert.equal(s.summary().orders,1);
    }
  });
}
test('another store, order or channel cannot settle a matching display number',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  for(const scope of [{store:'other'},{sourceOrderId:'2',eventId:'other'},{source:'line'}])
    assert.equal(s.settle(payment(scope)).disposition,'awaiting-create');
  assert.equal(s.inspect(input())?.payment,'unpaid');
});
test('a refund snapshot may arrive first and cannot be rolled back by older captures',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.settle(refund()).disposition,'saved');
  assert.equal(s.settle(payment()).disposition,'stale');
  assert.equal(s.settle(payment()).disposition,'stale');
  assert.equal(s.settle(payment({sourceSequence:4,eventId:'new'})).disposition,'conflict');
  assert.equal(s.settle(refund({sourceSequence:5,refundedMinor:500,eventId:'less'})).disposition,'conflict');
  assert.equal(s.inspect(input())?.settlement?.paidMinor,40000);
});
test('source order and settlement revisions share one monotonic sequence',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.settle(payment()).disposition,'saved');
  assert.equal(s.ingest(input({sourceSequence:3,eventId:'later'})).disposition,'conflict');
  assert.equal(s.ingest(input({sourceSequence:3,eventId:'same',payment:'paid'})).disposition,'saved');
  assert.equal(s.inspect(input())?.settlement?.paidMinor,51000);
  assert.equal(s.settle(refund()).disposition,'conflict');
});
test('duplicate snapshots compare money and hash, with no second application',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  s.settle(refund());
  assert.equal(s.settle(refund({eventId:'another'})).disposition,'duplicate');
  for(const change of [{eventId:'changed',refundedMinor:1000},{eventId:'hash',payloadHash:h},
      {refundedMinor:40000}]) assert.equal(s.settle(refund(change)).disposition,'conflict');
  assert.equal(s.inspect(input())?.settlement?.refundedMinor,11000);
});
test('the same event ID on different topics does not alias create or capture',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  assert.equal(s.settle(payment({eventId:'evt-1'})).disposition,'saved');
  assert.equal(s.settle(refund({eventId:'evt-1'})).disposition,'saved');
  assert.deepEqual(s.summary(),{orders:1,events:3});
});
test('amount and currency must match the original before recording receipts',()=>{
  for(const change of [{totalMinor:null},{totalMinor:50000},{currency:'USD'},{payment:'refunded' as const}]) {
    const s=createCrossChannelIntake(); s.ingest(input(change));
    assert.equal(s.settle(payment()).disposition,'conflict');
    assert.equal(s.inspect(input())?.settlement,undefined);
  }
});
test('unverified, incomplete, unbalanced or malformed input cannot reserve an event',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  for(const change of [{transportVerified:false},{complete:false},{email:'ignored'},{currency:'EUR'},
    {topic:'create'},{topic:'refund'},{capturedMinor:0},{capturedMinor:51001},{refundedMinor:-1},
    {refundedMinor:51001},{refundedMinor:1.5},{refundedMinor:1},{totalMinor:null},
    {capturedMinor:Number.MAX_SAFE_INTEGER+1},{totalMinor:0},{sourceSequence:-1},{payloadHash:''}])
    assert.equal(s.settle(payment(change)).disposition,'invalid');
  assert.equal(s.summary().events,1);
  assert.equal(s.settle(payment()).disposition,'saved');
});

test('paid create can receive the missing breakdown at the same source revision',()=>{
  const s=createCrossChannelIntake();
  s.ingest(input({payment:'paid',sourceSequence:2,payloadHash:'b'.repeat(64)}));
  assert.equal(s.settle(payment()).disposition,'saved');
  assert.equal(s.inspect(input())?.settlement?.paidMinor,51000);
  assert.equal(s.settle(refund({capturedMinor:20000})).disposition,'conflict');
  assert.equal(s.settle(refund({eventId:'good'})).disposition,'saved');
  assert.equal(s.inspect(input())?.settlement?.paidMinor,40000);
});
test('a later create cannot silently change the settled currency or charge',()=>{
  for (const change of [{currency:'USD'},{totalMinor:null},{totalMinor:52000}]) {
    const s=createCrossChannelIntake(); s.ingest(input()); s.settle(payment());
    assert.equal(s.ingest(input({sourceSequence:3,eventId:'next',payment:'paid',...change})).disposition,'conflict');
    assert.equal(s.inspect(input())?.sourceSequence,2);
  }
});
test('partial capture can be fully returned without treating the balance due as a refund',()=>{
  const s=createCrossChannelIntake(); s.ingest(input());
  s.settle(payment({capturedMinor:10000}));
  assert.equal(s.settle(refund({capturedMinor:10000,refundedMinor:10000})).disposition,'saved');
  const row=s.inspect(input());
  assert.deepEqual(row?.settlement,{capturedMinor:10000,refundedMinor:10000,paidMinor:0});
  assert.equal(row?.payment,'refunded');
  assert.equal(s.settle(payment({eventId:'late',sourceSequence:4})).disposition,'conflict');
});
test('drop in cumulative captures is rejected even when total paid stays positive',()=>{
  const s=createCrossChannelIntake(); s.ingest(input()); s.settle(payment({capturedMinor:35000}));
  assert.equal(s.settle(refund({capturedMinor:20000})).disposition,'conflict');
  assert.equal(s.inspect(input())?.settlement?.paidMinor,35000);
});
