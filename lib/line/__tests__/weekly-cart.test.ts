import assert from 'node:assert/strict';
import { it } from 'node:test';
import { simulateWeeklyCart, weeklyCartFlex } from '../weekly-cart';
import { previewWeeklyLine } from '../weekly-native';
import { auditWeeklyCampaign } from '../weekly-public';
import { approved, start, week, photo } from './weekly-fixture';

const ownerKey = 'demo';
const base = { snapshot:approved(), now:start, compatible:true, units:new Map([['51',3]]) };
const view = 'jd=shop_cart';
const checkout = (v:number) => 'jd=weekly_checkout&v='+v;
const edit = (v:number, from:number, to:number) =>
  'jd=weekly_qty&v='+v+'&variant=51&from='+from+'&to='+to;

function postbacks(input:unknown) {
  const json = JSON.stringify(input);
  assert.doesNotMatch(json, /internal-only|hidden|unitCost|discountId|cost|"uri"/);
  const keys = [...json.matchAll(/"data":"([^"]+)"/g)].map(m=>m[1]);
  assert.ok(keys.every(k=>k.length<=300 && !/price|minor|amount/i.test(k)));
  return keys;
}
function adds(check = base) {
  const list = previewWeeklyLine({type:'text',value:'本週優惠'},check.snapshot,check.now);
  return postbacks(list).filter(s=>s.startsWith('jd=weekly_add'));
}
const add = adds()[0];
function setup() {
  const run = simulateWeeklyCart(ownerKey);
  let i = 0;
  return (data:string, changes:Partial<Parameters<typeof run>[1]>={}, eventId='e'+ ++i, actor=ownerKey) =>
    run({ownerKey:actor,eventId,data}, {...base,...changes});
}

it('follows real Flex postbacks from list to quantity edit to exact checkout review',()=>{
  const send = setup();
  const first = send(add);
  const card = weeklyCartFlex(first);
  assert.ok(JSON.stringify(card).includes(photo));
  assert.ok(JSON.stringify(card).includes('NT$112.50'));
  const plus = postbacks(card).find(k=>k.endsWith('&to=2'))!;
  assert.equal(plus,edit(1,1,2));
  const two = send(plus);
  assert.equal(two.kind,'cart');
  const pay = postbacks(weeklyCartFlex(two)).find(k=>k.startsWith('jd=weekly_checkout'))!;
  const checked = send(pay);
  assert.equal(checked.kind,'checkout');
  assert.equal(checked.quote.subtotalMinor,25000);
  assert.equal(checked.quote.discountMinor,2500);
  assert.equal(checked.quote.merchandiseMinor,22500);
  assert.match(JSON.stringify(weeklyCartFlex(checked)),/尚未計入運費/);
});
it('rejects event ID reuse with altered payload, replay, stale quantities and stale checkout',()=>{
  const send = setup();
  send(add,{},'a');
  assert.equal(send(add,{},'a').kind,'duplicate');
  assert.equal(send(edit(1,1,2),{},'a').kind,'conflict');
  assert.equal(send(edit(1,2,3)).kind,'stale');
  assert.equal(send(edit(1,1,2)).kind,'cart');
  assert.equal(send(edit(1,1,2)).kind,'stale');
  assert.equal(send(checkout(1)).kind,'stale');
  assert.equal(send(checkout(2),{},'b').kind,'checkout');
  assert.equal(send(checkout(2),{},'b').kind,'duplicate');
  assert.equal(send(checkout(2)).kind,'stale');
});
it('does not trust forged prices, quantity jumps or another owner',()=>{
  const send = setup();
  assert.equal(send(add,{},'a','different').kind,'invalid');
  assert.equal(send(add,{},'a').kind,'cart');
  for(const payload of [edit(1,1,3),edit(1,1,2)+'&price=1',checkout(1)+'&amount=0',add+'&discount=100']) {
    assert.equal(send(payload).kind,'invalid');
  }
  const out=send(view);
  assert.equal(out.kind,'cart');
  assert.equal(out.quote.merchandiseMinor,11250);
});
it('blocks stacking, unavailable or missing stock and permits a later valid retry',()=>{
  const send=setup();
  send(add);
  assert.equal(send(edit(1,1,2),{units:new Map([['51',1]])}).kind,'stock');
  assert.equal(send(checkout(1),{compatible:false}).kind,'stacking');
  assert.equal(send(checkout(1),{units:new Map()}).kind,'stock');
  assert.equal(send(checkout(1)).kind,'checkout');
});
it('requires a new confirmation after each price change and never confirms a payment',()=>{
  const send=setup();
  send(add);
  const newer = {snapshot:approved(130)};
  const newest = {snapshot:approved(135)};
  const update=send(checkout(1),newer);
  assert.equal(update.kind,'confirm');
  assert.ok(postbacks(weeklyCartFlex(update)).includes(update.action));
  const again=send(update.action,newest);
  assert.equal(again.kind,'confirm');
  assert.equal(again.quote.items[0].previousMinor,11250);
  assert.equal(again.quote.merchandiseMinor,12150);
  assert.equal(send(update.action,newest).kind,'stale');
  const confirmed=send(again.action,newest);
  assert.equal(confirmed.kind,'cart');
  assert.equal(send(checkout(confirmed.version),newest).kind,'checkout');
});
it('cross-week same price requires confirmation, and confirmation rechecks availability',()=>{
  const send=setup();
  send(add);
  const next={snapshot:approved(125,start+week),now:start+week};
  const out=send(checkout(1),next);
  assert.equal(out.kind,'confirm');
  assert.equal(send(out.action,{...next,units:new Map()}).kind,'stock');
  assert.equal(send(out.action,{...next,compatible:false}).kind,'stacking');
  assert.equal(send(out.action,{snapshot:null}).kind,'inactive');
});
it('revocation and expiry have no regular-price fallback and support native removal',()=>{
  const send=setup();
  send(add);
  const revoked=approved();
  revoked[2]!.status='revoked';
  assert.equal(send(checkout(1),{snapshot:revoked}).kind,'inactive');
  const expired=send(view,{now:start+week});
  assert.equal(expired.kind,'inactive');
  const controls=postbacks(weeklyCartFlex(expired));
  assert.ok(!controls.some(k=>k.includes('checkout')));
  const remove=controls.find(k=>k.endsWith('&to=0'))!;
  assert.equal(send(remove,{snapshot:null}).kind,'removed');
  assert.equal(send(view).kind,'empty');
  assert.ok(postbacks(weeklyCartFlex(send(view))).includes('jd=shop_weekly'));
});
it('checks every line and does not commit a partial edit when another pool runs out',()=>{
  const snapshot=approved();
  const [s,,a,d,photos]=snapshot;
  s.variants=[...s.variants,{...s.variants[0],legacyResourceId:'62',product:{...s.variants[0].product,legacyResourceId:'6'}}];
  s.tiers=[...s.tiers,{...s.tiers[0],variantId:'62'}];
  s.terms=[...s.terms,{...s.terms[0],variantId:'62',productId:'6'}];
  d!.prices=[...d!.prices,{...d!.prices[0],productId:'6',variantId:'62'}];
  snapshot[4]=[...photos,{...photos[0],productId:'6',variantId:'62'}];
  a!.revision=auditWeeklyCampaign(s,[],start,start)!.revision;
  const full={...base,snapshot,units:new Map([['51',3],['62',2]])};
  const keys=adds(full);
  assert.equal(keys.length,2);
  const send=setup();
  for(const k of keys) assert.equal(send(k,full).kind,'cart');
  assert.equal(send(edit(2,1,2),{snapshot}).kind,'stock');
  const checked=send(checkout(2),full);
  assert.equal(checked.kind,'checkout');
  assert.equal(checked.quote.merchandiseMinor,22500);
  assert.deepEqual(checked.quote.items.map(i=>i.quantity),[1,1]);
});

it('reopens details from the cart image with the same variant and deadline',()=>{
  const send=setup();
  const card=weeklyCartFlex(send(add));
  const detail=postbacks(card).find(k=>k.startsWith('jd=weekly_detail'))!;
  const result=previewWeeklyLine({type:'postback',value:detail},base.snapshot,start);
  assert.equal(result.kind,'reply');
  assert.match(JSON.stringify(result),/商品詳情/);
  assert.ok(postbacks(result).includes(add));
  assert.ok(JSON.stringify(card).includes('2026-12-21 09:00 前有效'));
});
it('does not silently edit quantity on price change or allow an unissued confirmation',()=>{
  const send=setup();
  send(add);
  const updated={snapshot:approved(130)};
  assert.equal(send(edit(1,1,2),updated).kind,'stale');
  assert.equal(send('jd=weekly_confirm&v=1&rev='+updated.snapshot[2]!.revision,updated).kind,'stale');
  const prompt=send(view,updated);
  assert.equal(prompt.kind,'confirm');
  assert.equal(prompt.quote.items[0].quantity,1);
  const remove=postbacks(weeklyCartFlex(prompt)).find(k=>k.endsWith('&to=0'))!;
  assert.equal(send(remove,updated).kind,'removed');
  assert.equal(send(prompt.action,updated).kind,'stale');
});
it('rejects tampered discount evidence and a lower Shopify limit than the allocation',()=>{
  const send=setup();
  send(add);
  const tampered=approved();
  tampered[3]!.prices[0].sale=1;
  assert.equal(send(checkout(1),{snapshot:tampered}).kind,'inactive');
  const low=approved();
  low[0].variants[0].inventoryQuantity=1;
  assert.equal(send(edit(1,1,2),{snapshot:low}).kind,'stock');
  const next=send(view);
  assert.equal(next.kind,'cart');
  assert.equal(next.quote.merchandiseMinor,11250);
});
