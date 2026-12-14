import test from 'node:test';
import assert from 'node:assert/strict';
import {base,fixture,row} from './welcome-fixture.mjs';
import {prepareMemberBenefits} from './member-benefits.mjs';

function example(rows=[]) {
  const x=fixture(rows),owner={shop:base.shop,member:base.member};
  const item={...owner,key:'private-event',ledger:'shopping',points:1250,reason:'earn',
    channel:'line',origin:'private-order',occurredAt:4,verified:true};
  x.points={...owner,revision:'points-1',verified:true,complete:true,errorFree:true,expiresAt:25,
    closing:{shopping:1250,refill:8},events:[item,
      {...item,key:'pet-1',ledger:'refill',points:5,channel:'refill',store:'store-a',pet:'pet-a'},
      {...item,key:'pet-2',ledger:'refill',points:3,channel:'refill',store:'store-b',pet:'pet-b'}]};
  x.pointRev='points-1';x.pointReads=0;x.whileReading=()=>{};
  x.source.pointRevision=o=>{assert.deepEqual(o,owner);return x.pointRev;};
  x.source.readPoints=async o=>{
    assert.deepEqual(o,owner);x.pointReads++;x.whileReading();return x.points;
  };
  x.prepare=()=>prepareMemberBenefits(x.source);
  x.show=async()=> (await x.prepare())();
  return x;
}
function hidden(v) {
  assert.deepEqual(v,{type:'text',text:'暫時無法查詢會員權益，請稍後再試。'});
}
test('uses two separate balances and only the permitted coupon copy',async()=>{
  const x=example();const before=structuredClone(x.points);
  const card=await x.show(),json=JSON.stringify(card);
  assert.equal(card.type,'flex');
  assert.match(json,/購物點數.*1,250 點.*換罐點數.*8 點.*新會員加入禮/);
  assert.doesNotMatch(json,/私人|1,258|pet-|store-|private-|redemption|origin|FMMEMBER90|首購|verified|member|revision|customer|subject|可兌換|可併用/);
  assert.deepEqual(x.points,before);assert.equal(x.pointReads,1);
});
test('both zero balances need a complete statement and explicit closing totals',async()=>{
  const x=example();x.points.events=[];x.points.closing={shopping:0,refill:0};
  assert.equal(JSON.stringify(await x.show()).match(/"0 點"/g).length,2);
  delete x.points.closing.refill;hidden(await x.show());
});
test('same event replay does not add points twice',async()=>{
  const x=example();x.points.events.push({...x.points.events[0]});
  assert.equal((await x.show()).type,'flex');
});
test('a refund only affects the matching ledger through a verified reversal',async()=>{
  const x=example([row('shopify','refunded')]);
  x.points.events.push({...x.points.events[0],key:'refund',points:-1250,reason:'refund',
    reverses:'private-event',occurredAt:8});
  x.points.closing.shopping=0;
  const json=JSON.stringify(await x.show());
  assert.match(json,/購物點數.*0 點.*換罐點數.*8 點/);assert.doesNotMatch(json,/加入禮/);
});
for(const [label,change] of [
  ['paid LINE customer',x=>x.rows.push(row())],
  ['earlier guest history incomplete',x=>x.facts.coverage.guests=false],
  ['prior redemption',x=>x.facts.redemptions=1],
  ['pending refund review',x=>x.rows.push(row('partner','partially_refunded'))],
  ['inactive offer',x=>x.facts.offers.welcome.active=false],
]) test(label+' hides the promotion without hiding verified balances',async()=>{
  const x=example();change(x);const v=JSON.stringify(await x.show());
  assert.match(v,/購物點數.*換罐點數/);assert.doesNotMatch(v,/加入禮|指定商品|首購/);
});
for(const [label,change] of [
  ['not logged in',x=>x.session.verified=false],['wrong customer',x=>x.session.customer='other'],
  ['wrong return target',x=>x.source.result.route='other'],['previous session',x=>x.session.session='new'],
  ['closed authority',x=>x.ledger.close()],['unverified offer',x=>x.facts.verified=false],
  ['missing points revision',x=>x.pointRev=''],['stale during order read',x=>x.duringOrder=()=>x.orders='r2'],
]) test(label+' prevents fetching points',async()=>{
  const x=example();change(x);hidden(await x.show());assert.equal(x.pointReads,0);
});
for(const [label,change] of [
  ['another shop',p=>p.shop='other'],['another owner',p=>p.member='other'],
  ['row shop conflict',p=>p.events[0].shop='other'],['row owner conflict',p=>p.events[0].member='other'],
  ['unverified row',p=>p.events[0].verified=false],['unverified batch',p=>p.verified=false],
  ['future event',p=>p.events[0].occurredAt=11],['expired statement',p=>p.expiresAt=10],
  ['truncated batch',p=>p.complete=false],['error in source',p=>p.errorFree=false],
  ['closing mismatch',p=>p.closing.shopping=0],['missing ledger',p=>delete p.closing.refill],
  ['stale snapshot',p=>p.revision='wrong'],['conflicting keys',p=>p.events.push({...p.events[0],points:1})],
]) test(label+' cannot present partial or fabricated balances',async()=>{
  const x=example();change(x.points);hidden(await x.show());
});
for(const [label,change] of [
  ['payment revision',x=>x.payments='new'],['new order',x=>x.orders='new'],
  ['rebind',x=>x.session.generation='new'],['logout',x=>x.session.verified=false],
  ['used coupon',x=>x.promo='used'],['points changed',x=>x.pointRev='new'],
  ['expiry boundary',x=>x.time=25],['clock regression',x=>x.time=9],
  ['authority outage',x=>x.source.pointRevision=()=>{throw Error('offline');}],
  ['reader replacement',x=>x.source.readPoints=async()=>x.points],
]) test(label+' invalidates both loading and ready states',async()=>{
  const x=example();x.whileReading=()=>change(x);hidden(await x.show());
  const y=example(),release=await y.prepare();assert.equal(release().type,'flex');
  change(y);hidden(release());
  y.time=10;y.orders='order-1';y.payments='payment-1';y.promo='promo-1';y.pointRev='points-1';
  hidden(release());
});
test('a transient source failure allows a fresh read without reviving the failed one',async()=>{
  const x=example(),read=x.source.readPoints;
  x.source.readPoints=async()=>{throw Error('internal');};
  const stale=await x.prepare();hidden(stale());
  x.source.readPoints=read;assert.equal((await x.show()).type,'flex');hidden(stale());
});
test('mutating a source object or an earlier card cannot change a released balance',async()=>{
  const x=example(),release=await x.prepare();
  const v=release();v.contents.body.contents.length=0;
  x.points.events[0].points=99;x.points.closing.shopping=99;
  assert.match(JSON.stringify(release()),/1,250 點/);
});
