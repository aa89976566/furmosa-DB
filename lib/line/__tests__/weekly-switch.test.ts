import assert from 'node:assert/strict';
import { it } from 'node:test';
import { routeWeekly } from '../weekly-router';
import { simulateWeeklyCart } from '../weekly-cart';
import { createCartSessions, simulateCartSwitch } from '../weekly-switch';
import { approved, photo, start, week } from './weekly-fixture';

const ownerKey = 'private-binding';
const view = 'jd=shop_cart';
const add = 'jd=shop_add&variant=62&category=all';
const normal = '查看一般購物車';
const offers = '查看優惠購物車';
function key(card:string,label:string) {
  const data = [...card.matchAll(/"label":"([^"]+)","data":"([^"]+)"/g)].find(m=>m[1]===label)?.[2];
  assert.ok(data,label);
  assert.ok(data.length<=300);
  return data;
}
function setup() {
  const regular = simulateWeeklyCart(ownerKey);
  const weekly = simulateWeeklyCart(ownerKey);
  const snapshot = approved();
  const product = {productId:'6',variantId:'62',title:'一般商品',variantTitle:'單入',imageUrl:photo,
    priceMinor:8000,currency:'TWD',stock:3,eligible:true};
  const check = {catalog:[product],snapshot,now:start,compatible:true,units:new Map([['51',3],['62',3]])};
  const sale = 'jd=weekly_add&rev='+snapshot[2]!.revision+'&product=5&variant=51';
  assert.equal(regular({ownerKey,eventId:'seed1',data:add},check).kind,'cart');
  assert.equal(weekly({ownerKey,eventId:'seed2',data:sale},check).kind,'cart');
  const auth = {ownerKey,verified:true,revision:'private-pair-1',mode:'both' as 'both'|'regular'|'weekly'};
  const startSession=createCartSessions();
  const login=()=>startSession({ownerKey,regular,weekly,current:()=>auth});
  const switchCart = login();
  const ctx:Omit<Parameters<typeof routeWeekly>[1],'eventId'> = {
    ownerKey,weeklyCart:true,run:weekly,switchCart,reload:async()=>check,
  };
  let n=0;
  async function send(value:string,eventId='event'+ ++n) {
    const out = await routeWeekly({value,type:value.startsWith('jd=')?'postback':'text'}, {...ctx,eventId});
    assert.equal(out?.type,'flex');
    const card=JSON.stringify(out);
    assert.doesNotMatch(card,/private-|internal-only|unitCost|"uri"|jd=weekly_(qty|checkout|confirm)/);
    return card;
  }
  async function open(label:string) { return send(key(await send(view),label)); }
  return {send,open,ctx,auth,check,product,sale,login,regular,weekly};
}
it('preserves the original dual-only adapter for callers without a mode',async()=>{
  const {ctx,auth,regular,weekly,open}=setup();
  ctx.switchCart=simulateCartSwitch({ownerKey,regular,weekly,current:()=>auth});
  assert.match(await open(normal),/商品小計 NT\$80"/);
  assert.match(await open(offers),/商品小計 NT\$112.50/);
});
it('reopens the weekly cart on explicit add, without moving the regular items',async()=>{
  const {ctx,auth,regular,weekly,open,send,sale}=setup();
  ctx.switchCart=createCartSessions()({ownerKey,regular,current:()=>auth,weekly:(event,prices)=>{
    const result=weekly(event,prices);
    if(result.kind==='removed') auth.mode='regular';
    if(result.kind==='cart' && event.data===sale) auth.mode='both';
    return result;
  }});
  assert.match(await send(key(await open(offers),'移除')),/已移除/);
  const single=await send(view);
  assert.match(single,/一般商品/);
  assert.match(await send(sale,'reopen'),/商品小計 NT\$112.50/);
  assert.match(await send(sale,'reopen'),/已處理/);
  assert.match(await send(key(single,'＋')),/重新確認/);
  assert.match(await open(normal),/商品小計 NT\$80"/);
});
it('does not invite another add if mode readback lags behind a successful write',async()=>{
  const {auth,send,open,sale}=setup();
  await send(key(await open(offers),'移除'));
  auth.mode='regular';
  assert.match(await send(sale,'once'),/勿重複加購/);
  auth.mode='both';
  assert.match(await send(sale,'once'),/已處理/);
  assert.match(await open(offers),/商品小計 NT\$112.50/);
});
it('never applies raw quantity or checkout buttons to the sole survivor',async()=>{
  const {auth,send}=setup();
  auth.mode='weekly';
  for(const data of ['jd=weekly_qty&v=1&variant=51&from=1&to=2','jd=weekly_checkout&v=1']){
    const result=await send(data);
    assert.match(result,/商品小計 NT\$112.50/);
    assert.doesNotMatch(result,/"altText":"優惠購物車｜核對結帳商品"/);
  }
});
for(const remaining of ['regular','weekly'] as const){
  it('after removal only shows the surviving '+remaining+' cart and rejects previous controls',async()=>{
    const {open,send,auth}=setup();
    const cart=await open(remaining==='regular'?offers:normal);
    assert.match(await send(key(cart,'移除')),/已移除/);
    auth.mode=remaining;
    for(const label of ['＋','核對結帳商品']) assert.match(await send(key(cart,label)),/重新確認/);
    const single=await send(view);
    assert.doesNotMatch(single,/切換購物車|查看一般購物車|查看優惠購物車/);
    assert.match(single,remaining==='regular'?/商品小計 NT\$80"/:/商品小計 NT\$112.50/);
    const two=await send(key(single,'＋'));
    assert.match(two,remaining==='regular'?/商品小計 NT\$160/:/商品小計 NT\$225/);
    auth.mode='both';
    assert.match(await send(key(two,'－')),/重新確認/);
  });
}
it('does not turn redelivered choice prompts into a single-cart add after login',async()=>{
  const {send,ctx,login,auth}=setup();
  const prompt=await send(add,'same');
  auth.mode='regular';
  ctx.switchCart=login();
  assert.match(await send(add,'same'),/已處理/);
  assert.match(await send(view,'same'),/重新確認操作/);
  assert.match(await send(key(prompt,'加入一般購物車')),/重新確認/);
  assert.match(await send(view),/商品小計 NT\$80"/);
  assert.match(await send(add),/商品小計 NT\$160/);
});
it('invalidates earlier sessions and their outstanding controls even with identical revisions',async()=>{
  const {send,ctx,login,open}=setup();
  const prior=ctx.switchCart;
  const plus=key(await open(offers),'＋');
  const latest=login();
  assert.match(await send(plus),/重新確認/);
  assert.match(await send(view),/重新確認/);
  ctx.switchCart=latest;
  assert.match(await send(plus),/重新確認/);
  assert.match(await open(offers),/商品小計 NT\$112.50/);
  assert.notEqual(prior,latest);
});
for(const change of ['login','mode'] as const){
  it('rejects a late edit after '+change+' during a price lookup',async()=>{
    const {ctx,login,send,auth,open,check}=setup();
    const plus=key(await open(normal),'＋');
    ctx.reload=async()=>{
      if(change==='login') ctx.switchCart=login();
      else auth.mode='regular';
      return check;
    };
    assert.match(await send(plus),/重新確認/);
    ctx.reload=async()=>check;
    auth.mode='regular';
    assert.match(await send(view),/商品小計 NT\$80"/);
  });
}
it('blocks missing or unknown cart modes without falling through to legacy handlers',async()=>{
  const {send,auth}=setup();
  for(const mode of [undefined,null,'other']){
    Object.assign(auth,{mode});
    assert.match(await send(add),/重新確認/);
  }
});
for(const command of [view,'購物車','查看購物車','jd=shop_checkout','繼續結帳','確認金額，繼續結帳']) {
  it('offers both carts without quoting or merging for '+command, async()=>{
    const {send}=setup();
    const menu=await send(command);
    assert.doesNotMatch(menu,/NT\$|核對結帳商品/);
    assert.notEqual(key(menu,normal),key(menu,offers));
    const cart=await send(key(menu,normal));
    assert.match(cart,/一般購物車/);
    assert.match(cart,/NT\$80/);
    assert.doesNotMatch(cart,/模擬商品/);
    const other=await send(key(await send(key(cart,'切換購物車')),offers));
    assert.match(other,/優惠購物車/);
    assert.match(other,/NT\$112.50/);
    assert.doesNotMatch(other,/一般商品/);
  });
}
it('invalidates the previous screen even when cart versions match',async()=>{
  const {open,send}=setup();
  const old=await open(offers);
  const latest=await open(normal);
  for(const label of ['＋','移除','核對結帳商品']) assert.match(await send(key(old,label)),/重新確認/);
  const two=await send(key(latest,'＋'),'same');
  assert.match(two,/NT\$160/);
  assert.match(await send(key(latest,'＋'),'same'),/已處理/);
  assert.match(await send(key(two,'＋'),'same'),/重新確認操作/);
  assert.match(await send(key(latest,'＋')),/重新確認/);
  assert.match(await send(key(two,'核對結帳商品')),/NT\$160/);
  assert.match(await open(offers),/NT\$112.50/);
});
it('rejects invalid or copied switches without legacy fallback',async()=>{
  const {send,ctx}=setup();
  const token=key(await send(view),normal);
  for(const data of [token+'&price=1',token+'&jd=shop_add','jd=shop_cart&'+token,token+'x']) {
    assert.doesNotMatch(await send(data),/NT\$/);
  }
  assert.doesNotMatch(await setup().send(token),/NT\$/);
  ctx.switchCart=undefined;
  assert.doesNotMatch(await send(token),/NT\$/);
});
it('does not apply old cart controls or implicit add to either cart',async()=>{
  const {send,open}=setup();
  for(const data of ['jd=shop_cart_qty&variant=62&from=1&to=2&page=1',
      'jd=weekly_qty&v=1&variant=51&from=1&to=2','jd=weekly_checkout&v=1']) {
    assert.doesNotMatch(await send(data),/NT\$/);
  }
  const choice=await send(add);
  assert.doesNotMatch(choice,/NT\$/);
  assert.match(await send(key(choice,'加入一般購物車')),/NT\$160/);
  assert.doesNotMatch(await open(offers),/一般商品/);
});
it('routes a fresh weekly add only to the offer cart and rejects redelivery',async()=>{
  const {send,open,sale}=setup();
  assert.match(await send(sale,'push'),/NT\$225/);
  assert.match(await send(sale,'push'),/已處理/);
  assert.doesNotMatch(await open(normal),/模擬商品/);
});
it('checks owner, verification and pair revision before reload',async()=>{
  for(const patch of [{verified:false},{ownerKey:'replacement'},{revision:'new'},{revision:''}]){
    const {ctx,send,auth}=setup();
    const token=key(await send(view),offers);
    Object.assign(auth,patch);
    let reads=0;
    ctx.reload=async()=>{reads++;throw Error()};
    assert.doesNotMatch(await send(token),/NT\$/);
    assert.equal(reads,0);
  }
});
it('loses access if binding changes while loading',async()=>{
  const {ctx,send,auth,check}=setup();
  const token=key(await send(view),normal);
  ctx.reload=async()=>{auth.verified=false;return check};
  assert.doesNotMatch(await send(token),/一般商品|NT\$/);
});
it('a new selection wins over a slow edit and duplicate deliveries',async()=>{
  const {open,ctx,send,check}=setup();
  const plus=key(await open(normal),'＋');
  let finish!:()=>void;
  ctx.reload=()=>new Promise(resolve=>{finish=()=>resolve(check)});
  const first=send(plus,'inflight');
  assert.match(await send(plus,'inflight'),/已處理/);
  await send(view);
  finish();
  assert.match(await first,/重新確認/);
  ctx.reload=async()=>check;
  assert.match(await open(normal),/商品小計 NT\$80"/);
});
it('rechecks stock, expiry and prices separately and requires a fresh confirmation',async()=>{
  const {open,send,check,product}=setup();
  product.priceMinor=9000;
  const prompt=await open(normal);
  assert.match(prompt,/確認更新購物車/);
  check.now+=week;
  assert.doesNotMatch(await open(offers),/核對結帳商品/);
  assert.match(await send(key(prompt,'確認更新購物車')),/重新確認/);
  const current=await send(key(await open(normal),'確認更新購物車'));
  assert.match(current,/商品小計 NT\$90/);
  product.stock=0;
  assert.match(await send(key(current,'核對結帳商品')),/可售數量不足/);
});
it('keeps a pending payment lookup ahead of a new cart choice',async()=>{
  const {ctx,send}=setup();
  ctx.pending=async()=>{throw Error('private-error')};
  assert.match(await send('繼續結帳'),/暫時無法查詢訂單/);
  assert.match(await send('jd=shop_pay_transfer&id=old'),/暫時無法查詢訂單/);
  assert.match(await send(view),/查看一般購物車/);
});

it('rejects ambiguous add requests before proposing a target',async()=>{
  const {send,open}=setup();
  for(const raw of [add+'&price=1',add+'&variant=62',add.replace('all','five_pack')]){
    assert.doesNotMatch(await send(raw),/加入一般購物車|加入優惠購物車/);
  }
  assert.match(await open(normal),/商品小計 NT\$80"/);
});
it('shows one switch per card, including after removing the last item',async()=>{
  const {send,open}=setup();
  const cart=await open(normal);
  const removed=await send(key(cart,'移除'));
  for(const card of [cart,removed,await open(normal)]){
    assert.equal(card.match(/"data":"jd=shop_cart"/g)?.length,1);
  }
  assert.match(await open(offers),/商品小計 NT\$112.50/);
});
it('preserves the other side on an unavailable catalog and a retried edit',async()=>{
  const {ctx,send,open}=setup();
  const reload=ctx.reload;
  const plus=key(await open(offers),'＋');
  ctx.reload=async()=>{throw Error('private-catalog')};
  assert.match(await send(plus),/無法確認商品價格/);
  ctx.reload=reload;
  assert.match(await send(plus),/重新確認/);
  assert.match(await open(offers),/商品小計 NT\$112.50/);
  assert.match(await open(normal),/商品小計 NT\$80"/);
});
it('binds a general add to just the selected side even with a repeated choice',async()=>{
  const {send,open}=setup();
  const menu=await send(add);
  const mixed=await send(key(menu,'加入優惠購物車'));
  assert.match(mixed,/商品小計 NT\$192.50/);
  assert.match(await send(key(menu,'加入一般購物車')),/重新確認/);
  assert.match(await open(normal),/商品小計 NT\$80"/);
});
it('keeps a verified open card lookup separate from both carts',async()=>{
  const {ctx,send}=setup();
  const payment={id:'mock-pay',ownerKey,orderId:'mock-id',status:'card_open',
    expiresAt:120,dueMinor:51000,nonce:'b'.repeat(64)};
  ctx.pending=async()=>({ownerKey,verified:true,generation:'7',now:100,orders:[
    {id:payment.orderId,ownerKey,generation:'7',active:true,status:'unpaid',currency:'TWD',dueMinor:51000,payment}
  ]});
  const pending=await send('繼續結帳');
  assert.match(pending,/查看新購物車/);
  assert.doesNotMatch(pending,/NT\$|查看一般購物車/);
  assert.match(await send(key(pending,'查看新購物車')),/查看優惠購物車/);
});
