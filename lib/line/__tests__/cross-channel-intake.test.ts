import test from 'node:test';
import assert from 'node:assert/strict';
import { createCrossChannelIntake, type IntakeCreate } from './cross-channel-intake.ts';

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
