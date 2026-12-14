import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePointHistory,projectPointHistory} from './points-ledger.mjs';

const now=1000;
function event(overrides={}) {
  return {key:'evt-1',ledger:'shopping',points:10,reason:'earn',channel:'shopify',
    origin:'order-1',occurredAt:900,verified:true,...overrides};
}
function fixture(events=[event(),event({key:'evt-2',ledger:'refill',points:3,
  channel:'refill',origin:'can-1',store:'store-a',pet:'pet-a'})]) {
  const identity={shop:'demo',owner:'member-a',subject:'line-a',generation:'g1',
    session:'s1',verified:true,expiresAt:2000};
  let current={...identity}, revision='r1', clock=now;
  return {source:{intent:{...identity},current:()=>current,revision:()=>revision,
    read:async()=>structuredClone(events),now:()=>clock},
    setCurrent:v=>{current=v},setRevision:v=>{revision=v},setNow:v=>{clock=v}};
}

test('keeps shopping and refill balances and histories separate',async()=>{
  const f=fixture(); const show=await preparePointHistory(f.source); const result=show();
  assert.deepEqual(result.balance,{shopping:10,refill:3});
  assert.equal(result.shopping.length,1); assert.equal(result.refill.length,1);
  assert.equal(result.refill[0].store,'store-a'); assert.equal(result.refill[0].pet,'pet-a');
});
test('preserves activity and redemption references without merging ledgers',()=>{
  const result=projectPointHistory([event({activity:'campaign-a'}),event({key:'r',ledger:'refill',
    points:-2,reason:'redeem',channel:'refill',origin:'reward-a',redemption:'reward-a'})]);
  assert.equal(result.shopping[0].activity,'campaign-a');
  assert.equal(result.refill[0].redemption,'reward-a');
});
test('an identical source replay is idempotent',()=>{
  const one=event(); assert.deepEqual(projectPointHistory([one,structuredClone(one)]).balance,
    {shopping:10,refill:0});
});
test('conflicting duplicate keys hide the whole projection',()=>{
  assert.equal(projectPointHistory([event(),event({points:20})]),null);
});
test('a same-ledger exact reversal is retained as history',()=>{
  const result=projectPointHistory([event(),event({key:'undo',points:-10,reason:'reversal',
    reverses:'evt-1',occurredAt:950})]);
  assert.equal(result.balance.shopping,0); assert.equal(result.shopping.length,2);
});
test('cross-ledger reversal is rejected',()=>{
  assert.equal(projectPointHistory([event(),event({key:'undo',ledger:'refill',points:-10,
    reason:'reversal',channel:'refill',origin:'x',reverses:'evt-1'})]),null);
});
test('unknown, wrong-value and non-reversal references are rejected',()=>{
  for(const x of [event({key:'u',points:-10,reason:'reversal',reverses:'missing'}),
    event({key:'u',points:-9,reason:'reversal',reverses:'evt-1'}),
    event({key:'u',points:-10,reason:'redeem',reverses:'evt-1'})])
    assert.equal(projectPointHistory([event(),x]),null);
});
test('invalid or unverified events do not produce a partial balance',()=>{
  for(const x of [event({verified:false}),event({points:1.5}),event({ledger:'combined'}),
    event({channel:'browser'}),event({store:''})]) assert.equal(projectPointHistory([event(),x]),null);
});
test('only the verified current member can prepare a view',async()=>{
  for(const edit of [f=>f.source.intent.verified=false,f=>f.setCurrent({...f.source.intent,subject:'old'}),
    f=>f.setCurrent({...f.source.intent,generation:'g0'}),f=>f.setNow(2000)]) {
    const f=fixture(); edit(f); assert.equal(await preparePointHistory(f.source),null);
  }
});
test('a binding or ledger revision change during read invalidates the result',async()=>{
  const f=fixture(); f.source.read=async()=>{f.setRevision('r2');return [event()]};
  assert.equal(await preparePointHistory(f.source),null);
});
test('a late rebind invalidates an already prepared response',async()=>{
  const f=fixture(); const show=await preparePointHistory(f.source);
  f.setCurrent({...f.source.intent,subject:'line-b',generation:'g2'});
  assert.equal(show(),null);
});
test('a late refund or adjustment revision invalidates an already prepared response',async()=>{
  const f=fixture(); const show=await preparePointHistory(f.source); f.setRevision('r2');
  assert.equal(show(),null);
});
test('source errors are retryable and reveal no balances',async()=>{
  const f=fixture(); f.source.read=async()=>{throw Error('private')};
  assert.equal(await preparePointHistory(f.source),null);
});
test('projection never returns identity, origin or verification internals',async()=>{
  const f=fixture(); const result=(await preparePointHistory(f.source))();
  const json=JSON.stringify(result);
  assert.doesNotMatch(json,/member-a|line-a|order-1|can-1|verified|origin/);
});
test('projection does not mutate trusted events',()=>{
  const rows=[event({pet:'pet-a'})], before=structuredClone(rows);
  projectPointHistory(rows); assert.deepEqual(rows,before);
});

test('an original can be reversed only once even with two different refund keys',()=>{
  const undo=event({key:'undo',reason:'refund',points:-10,reverses:'evt-1',occurredAt:925});
  assert.equal(projectPointHistory([event(),undo,{...undo,key:'again'}]),null);
  assert.equal(projectPointHistory([undo,event(),{...undo}]).balance.shopping,0);
});
test('a cycle cannot be presented as a pair of trusted reversals',()=>{
  assert.equal(projectPointHistory([event({reason:'reversal',reverses:'two'}),
    event({key:'two',points:-10,reason:'reversal',reverses:'evt-1'})]),null);
});
test('backdated reversal and orphan reversal are unresolved',()=>{
  for (const change of [{reverses:'evt-1',occurredAt:1},{reverses:null}])
    assert.equal(projectPointHistory([event(),event({key:'undo',reason:'reversal',points:-10,...change})]),null);
});
test('balances must remain safe integers even when each entry was safe',()=>{
  for(const sign of [-1,1]) assert.equal(projectPointHistory([event({points:sign*Number.MAX_SAFE_INTEGER}),
    event({key:'extra',points:sign,occurredAt:910})]),null);
});
test('a valid chain can reinstate an earlier reversal without double counting',()=>{
  const undo=event({key:'undo',points:-10,reason:'reversal',reverses:'evt-1',occurredAt:900});
  const restore=event({key:'restore',points:10,reason:'reversal',reverses:'undo',occurredAt:900});
  assert.equal(projectPointHistory([restore,undo,event()]).balance.shopping,10);
});
