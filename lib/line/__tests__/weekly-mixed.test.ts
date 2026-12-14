import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createCartLedger, simulateWeeklyCart, simulateWeeklyCartStore, weeklyCartFlex } from '../weekly-cart';
import { approved, photo, start } from './weekly-fixture';

const ownerKey = 'demo';
const snapshot = approved();
const add = 'jd=weekly_add&rev='+snapshot[2]!.revision+'&product=5&variant=51';
const regular = 'jd=shop_add&variant=62&category=all';
const view = 'jd=shop_cart';
const normal = {
  productId:'6',variantId:'62',title:'一般商品',variantTitle:'單件',priceMinor:8050,
  stock:3, eligible:true,currency:'TWD',imageUrl:photo+'&private=hidden',unitCost:'internal-only',
};
const restored = {...normal,productId:'5',variantId:'51',title:'模擬商品',variantTitle:'1 包',priceMinor:13200};
const base = {snapshot,now:start,compatible:true,units:new Map([['51',3],['62',2]]),catalog:[normal]};
function withdrawal() {
  const snapshot = approved();
  snapshot[2]!.status='revoked';
  snapshot[3]!.status='inactive';
  return {snapshot,catalog:[normal,restored]};
}
function setup(run=simulateWeeklyCart(ownerKey)) {
  let index=0;
  return (data:string, changes:Partial<Parameters<typeof run>[1]>={},eventId='n'+ ++index) =>
    run({data,ownerKey,eventId},{...base,...changes});
}
function controls(result:ReturnType<ReturnType<typeof simulateWeeklyCart>>) {
  const card=JSON.stringify(weeklyCartFlex(result));
  assert.doesNotMatch(card,/internal-only|hidden|unitCost|"uri"|rev=null/);
  const keys=[...card.matchAll(/"data":"([^"]+)"/g)].map(m=>m[1]);
  assert.ok(keys.every(k=>k.length<=300 && !/price|minor|amount/i.test(k)));
  return {card,keys,pay:keys.find(k=>k.startsWith('jd=weekly_checkout'))!};
}

it('keeps native controls and precise regular plus weekly totals in either order',()=>{
  for (const [first,last] of [[add,regular],[regular,add]]) {
    const send=setup();
    assert.equal(send(first).kind,'cart');
    const mixed=send(last);
    assert.equal(mixed.kind,'cart');
    const {keys,card}=controls(mixed);
    assert.ok(keys.includes('jd=shop_product&variant=62&category=all'));
    assert.match(card,/本週優惠/);
    const plus=keys.find(k=>k.endsWith('&variant=62&from=1&to=2'))!;
    const out=send(controls(send(plus)).pay);
    assert.equal(out.kind,'checkout');
    assert.equal(out.quote.subtotalMinor,28600);
    assert.equal(out.quote.discountMinor,1250);
    assert.equal(out.quote.merchandiseMinor,27350);
  }
});
it('does not silently mix two price types on one variant or trust client amounts',()=>{
  const send=setup();
  const ordinary='jd=shop_add&variant=51&category=all';
  const catalog=[normal,restored];
  assert.equal(send(ordinary,{catalog}).kind,'conflict');
  assert.equal(send(regular+'&price=1').kind,'invalid');
  assert.equal(send(regular.replace('all','weekly')).kind,'invalid');
  assert.equal(send(ordinary,{snapshot:null,catalog}).kind,'cart');
  assert.equal(send(add,{catalog}).kind,'conflict');
});
it('requires a unique active regular catalog row and rechecks every line atomically',()=>{
  const send=setup();
  send(regular);
  for (const catalog of [[],[normal,normal],...[{eligible:false},{currency:'USD'},{priceMinor:1.2},
      {imageUrl:'https://example.org/a.png'},{productId:'7'}].map(p=>[{...normal,...p}])]) {
    assert.equal(send(add,{catalog}).kind,'inactive');
  }
  assert.equal(send(add,{catalog:[{...normal,stock:0}]}).kind,'stock');
  assert.equal(send(add,{units:new Map([['51',2]])}).kind,'stock');
  assert.equal(send(add,{compatible:false}).kind,'stacking');
  const cart=send(view);
  assert.equal(cart.kind,'cart');
  assert.equal(cart.quote.items.length,1);
});
it('does not offer regular checkout on missing, inconsistent or unrelated revocation evidence',()=>{
  const send=setup();
  send(add);
  const {catalog}=withdrawal();
  assert.equal(send(view,{snapshot:null,catalog}).kind,'inactive');
  for(const mutate of [
    (s:typeof snapshot)=>{s[2]!.revision='0'.repeat(64);},
    (s:typeof snapshot)=>{s[3]!.id='other';},
    (s:typeof snapshot)=>{s[3]!.status='active';},
    (s:typeof snapshot)=>{s[3]!.prices=[];},
    (s:typeof snapshot)=>{s[3]!.prices[0].sale+=1;},
  ]) {
    const check=withdrawal();
    mutate(check.snapshot);
    const out=send(view,check);
    assert.equal(out.kind,'inactive');
    assert.equal(controls(out).pay,undefined);
  }
});
it('restores current catalog price only after explicit confirmation and a separate review',()=>{
  const send=setup();
  send(regular);
  const pay=controls(send(add)).pay;
  const check=withdrawal();
  const prompt=send(pay,check);
  assert.equal(prompt.kind,'confirm');
  assert.match(controls(prompt).card,/優惠已撤銷/);
  assert.equal(controls(prompt).pay,undefined);
  assert.equal(prompt.quote.items[1].previousMinor,11250);
  assert.equal(prompt.quote.items[1].unitMinor,13200);
  assert.equal(send(prompt.action,{...check,compatible:false}).kind,'stacking');
  assert.equal(send(prompt.action,{...check,units:new Map()}).kind,'stock');
  const updated=send(prompt.action,check);
  assert.equal(updated.kind,'cart');
  assert.equal(updated.quote.discountMinor,0);
  assert.equal(updated.quote.expiresAt,null);
  assert.doesNotMatch(controls(updated).card,/前有效|優惠已撤銷/);
  assert.equal(send(prompt.action,check).kind,'stale');
  const reviewed=send(controls(updated).pay,{...check,snapshot:null});
  assert.equal(reviewed.kind,'checkout');
  assert.equal(reviewed.quote.merchandiseMinor,21250);
});
it('binds confirmation to every price even when the total and campaign are unchanged',()=>{
  const send=setup();
  send(add);
  send(regular);
  const p=send(view,withdrawal());
  assert.equal(p.kind,'confirm');
  const check={...withdrawal(),catalog:[{...normal,priceMinor:7950},{...restored,priceMinor:13300}]};
  const again=send(p.action,check);
  assert.equal(again.kind,'confirm');
  assert.equal(again.quote.merchandiseMinor,p.quote.merchandiseMinor);
  assert.equal(again.quote.items[0].previousMinor,11250);
  assert.equal(send(p.action,check).kind,'stale');
  assert.equal(send(again.action,check).kind,'cart');
});
it('can remove withdrawn item and retain the other item without a weekly feed',()=>{
  const send=setup();
  send(regular);
  send(add);
  const prompt=send(view,withdrawal());
  assert.equal(prompt.kind,'confirm');
  const remove=controls(prompt).keys.find(k=>k.endsWith('&variant=51&from=1&to=0'))!;
  assert.equal(send(remove,{snapshot:null}).kind,'removed');
  assert.equal(send(prompt.action,withdrawal()).kind,'stale');
  const out=send(view,{snapshot:null});
  assert.equal(out.kind,'cart');
  assert.equal(out.quote.merchandiseMinor,8050);
});
it('rejects previous cart buttons and redeliveries across rebuilds sharing a ledger',()=>{
  const open=simulateWeeklyCartStore();
  const old=setup(open(ownerKey));
  const card=controls(old(regular,{},'old'));
  const current=setup(open(ownerKey));
  assert.equal(old(card.pay).kind,'stale');
  assert.equal(current(regular,{},'old').kind,'duplicate');
  assert.equal(current(add,{},'old').kind,'conflict');
  const next=controls(current(regular));
  assert.equal(current(card.pay).kind,'stale');
  assert.equal(current(card.keys.find(k=>k.endsWith('&to=2'))!).kind,'stale');
  assert.equal(current(next.pay).kind,'checkout');
});
it('rechecks regular prices during live offers without applying the weekly rate to them',()=>{
  const send=setup();
  send(add);
  const old=controls(send(regular));
  const check={catalog:[{...normal,priceMinor:8000}]};
  const prompt=send(old.pay,check);
  assert.equal(prompt.kind,'confirm');
  assert.equal(prompt.quote.items[1].previousMinor,8050);
  assert.equal(prompt.quote.items[1].unitMinor,8000);
  assert.equal(prompt.quote.discountMinor,1250);
  assert.equal(send(prompt.action,{catalog:[]}).kind,'inactive');
  const updated=send(prompt.action,check);
  assert.equal(updated.kind,'cart');
  assert.equal(updated.quote.merchandiseMinor,19250);
  assert.equal(send(old.pay,check).kind,'stale');
});
it('invalidates an old restoration prompt even for an identical cart in another simulated worker',()=>{
  const ledger=createCartLedger();
  const first=setup(simulateWeeklyCartStore(ledger)(ownerKey));
  first(add,{},'first-add');
  const prompt=first(view,withdrawal(),'first-prompt');
  assert.equal(prompt.kind,'confirm');
  const second=setup(simulateWeeklyCartStore(ledger)(ownerKey));
  assert.equal(second(add,{},'first-add').kind,'duplicate');
  assert.equal(second(add).kind,'cart');
  const next=second(view,withdrawal());
  assert.equal(next.kind,'confirm');
  assert.notEqual(prompt.action,next.action);
  assert.equal(first(prompt.action,withdrawal()).kind,'stale');
  assert.equal(second(prompt.action,withdrawal()).kind,'stale');
  assert.equal(second(next.action,withdrawal()).kind,'cart');
});
