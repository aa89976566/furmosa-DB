import assert from 'node:assert/strict';
import { it } from 'node:test';
import { routeWeekly } from '../weekly-router';
import { simulateWeeklyCart } from '../weekly-cart';
import { createCartSessions, simulateCartSwitch } from '../weekly-switch';
import { createCartEventReceipts, resumeCartEventReceipts } from '../weekly-receipts';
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
  const auth = {ownerKey,verified:true,revision:'private-pair-1',mode:'both' as 'both'|'regular'|'weekly'|'empty'};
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
it('a new selection wins while an in-flight replay stays non-mutating',async()=>{
  const {open,ctx,send,check}=setup();
  const plus=key(await open(normal),'＋');
  let finish!:()=>void;
  ctx.reload=()=>new Promise(resolve=>{finish=()=>resolve(check)});
  const first=send(plus,'inflight');
  assert.match(await send(plus,'inflight'),/勿重複操作/);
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

async function emptyPair(){
  const f=setup();
  const {auth,ctx,regular,weekly,open,send}=f;
  const previous=await open(normal);
  await send(key(previous,'移除'));
  auth.mode='weekly';auth.revision='private-only-sale';
  const last=await send(view);
  type Run=typeof regular;
  const calls:string[]=[];
  function adapter(side:'regular'|'weekly',run:Run):Run {
    return (event,prices)=>{
      calls.push(side);
      const result=run(event,prices);
      if(result.kind==='removed'){
        auth.mode='empty';auth.revision='private-empty';
      } else if(result.kind==='cart' && auth.mode==='empty'){
        auth.mode=side;auth.revision='private-rebuilt';
      }
      return result;
    };
  }
  // Process the last removal through the same session that issued its key.
  await send(key(last,'移除'));
  auth.mode='empty';auth.revision='private-empty';
  ctx.switchCart=createCartSessions()({ownerKey,current:()=>auth,
    regular:adapter('regular',regular),weekly:adapter('weekly',weekly)});
  return {...f,previous,last,calls};
}
it('shows verified empty carts without a price lookup or checkout',async()=>{
  const {send,ctx,calls}=await emptyPair();
  let reads=0;
  ctx.reload=async()=>{reads++;throw Error('private-prices')};
  for(const data of [view,'購物車','jd=shop_checkout','jd=weekly_qty&v=1&variant=51&from=1&to=2']){
    const card=await send(data);
    assert.match(card,/購物車目前沒有商品/);
    assert.match(card,/本週優惠/);assert.match(card,/繼續逛街/);
    assert.doesNotMatch(card,/NT\$|結帳|付款|切換購物車|重新確認/);
  }
  assert.equal(reads,0);assert.deepEqual(calls,[]);
});
for(const side of ['regular','weekly'] as const) {
  it('rebuilds '+side+' only on an explicit add, ignores old edits and duplicate delivery',async()=>{
    const {send,auth,calls,previous,last,sale}=await emptyPair();
    for(const card of [previous,last]){
      for(const label of ['＋','移除','核對結帳商品']) assert.match(await send(key(card,label)),/重新確認/);
    }
    assert.deepEqual(calls,[]);
    const data=side==='regular'?add:sale;
    const cart=await send(data,'rebuild');
    assert.match(cart,side==='regular'?/一般購物車｜確認商品與數量/:/優惠購物車｜確認商品與數量/);
    assert.equal(auth.mode,side);
    assert.match(await send(data,'rebuild'),/已處理/);
    assert.deepEqual(calls,[side]);
    const removed=await send(key(cart,'移除'),'last-remove');
    assert.match(removed,/已移除/);assert.match(removed,/購物車目前沒有商品/);
    assert.doesNotMatch(removed,/切換購物車|結帳/);
    assert.match(await send(key(cart,'移除'),'last-remove'),/已處理/);
    assert.match(await send(key(cart,'＋')),/重新確認/);
    assert.equal(auth.mode,'empty');
    assert.match(await send(view),/購物車目前沒有商品/);
    assert.deepEqual(calls,[side,side]);
  });
}
it('does not treat absent ownership or unknown modes as empty carts',async()=>{
  const {send,auth}=await emptyPair();
  auth.verified=false;
  assert.doesNotMatch(await send(view),/目前沒有商品/);
  auth.verified=true;
  Object.assign(auth,{mode:'unknown'});
  assert.match(await send(view),/重新確認/);
});
it('still gives precedence to original pending payments when neither cart has items',async()=>{
  const {ctx,send,calls}=await emptyPair();
  ctx.pending=async()=>{throw Error('private-error')};
  assert.match(await send('繼續結帳'),/暫時無法查詢訂單/);
  assert.match(await send(view),/購物車目前沒有商品/);
  assert.deepEqual(calls,[]);
});
it('does not replay a failed first add after prices recover',async()=>{
  const {ctx,send,calls}=await emptyPair();
  const reload=ctx.reload;
  ctx.reload=async()=>{throw Error('private-price')};
  const failure=await send(add,'failed-add');
  assert.match(failure,/無法確認商品價格/);
  assert.match(failure,/未變更/);
  assert.doesNotMatch(failure,/jd=shop_add|jd=weekly_add|NT\$/);
  ctx.reload=reload;
  assert.match(await send(add,'failed-add'),/已處理/);
  assert.match(await send(key(failure,'重新查看購物車')),/購物車目前沒有商品/);
  assert.deepEqual(calls,[]);
  assert.match(await send(add,'fresh-add'),/商品小計 NT\$80"/);
});
for(const action of ['＋','移除','核對結帳商品']) {
  it('price failure offers only a read, without retrying '+action,async()=>{
    const {send,open,ctx}=setup();
    const original=key(await open(normal),action);
    const reload=ctx.reload;
    ctx.reload=async()=>{throw Error('private-price')};
    const failed=await send(original,'failed');
    assert.match(failed,/無法確認商品價格/);
    const retry=key(failed,'重新查看購物車');
    ctx.reload=reload;
    const card=await send(retry,'refresh');
    assert.match(card,/一般購物車｜確認商品與數量/);
    assert.match(card,/商品小計 NT\$80"/);
    assert.match(await send(retry,'refresh'),/已處理/);
    assert.match(await send(retry),/重新確認/);
    assert.match(await send(original),/重新確認/);
    assert.match(await open(offers),/商品小計 NT\$112.50/);
  });
}
it('a price failure retry cannot cross versions or logins',async()=>{
  for(const change of ['version','login']){
    const {send,ctx,auth,open,login}=setup();
    const plus=key(await open(normal),'＋');
    let calls=0;
    ctx.reload=async()=>{calls++;throw Error('private-price')};
    const retry=key(await send(plus),'重新查看購物車');
    if(change==='version') auth.revision='private-new';
    else ctx.switchCart=login();
    assert.match(await send(retry),/重新確認/);
    assert.equal(calls,1);
  }
});
it('no retry for a lookup that loses its verified owner during failure',async()=>{
  const {send,ctx,auth,open}=setup();
  const plus=key(await open(normal),'＋');
  ctx.reload=async()=>{auth.verified=false;throw Error('private-price')};
  const reply=await send(plus);
  assert.doesNotMatch(reply,/重新查看購物車|NT\$|weekly_switch/);
  assert.match(reply,/重新確認/);
});

it('loses a first-add retry when the empty pair has been replaced',async()=>{
  const {send,ctx,auth,calls,sale}=await emptyPair();
  const reload=ctx.reload;
  ctx.reload=async()=>{throw Error('private')};
  const retry=key(await send(sale),'重新查看購物車');
  ctx.reload=reload;
  auth.revision='private-empty-new';
  assert.match(await send(retry),/重新確認/);
  assert.deepEqual(calls,[]);
});
it('a failed lookup with an outdated ticket cannot replace newer controls',async()=>{
  const {send,ctx,open}=setup();
  const edit=key(await open(normal),'＋');
  let reject!:(reason:Error)=>void;
  const reload=ctx.reload;
  ctx.reload=()=>new Promise((_,fail)=>{reject=fail});
  const late=send(edit);
  ctx.reload=reload;
  const cart=await open(offers);
  reject(new Error('private-network'));
  assert.doesNotMatch(await late,/重新查看購物車|NT\$|weekly_switch/);
  assert.match(await send(key(cart,'＋')),/商品小計 NT\$225/);
});
it('an invalid price timestamp cannot create a cart or mutate it on retry',async()=>{
  const {ctx,send,check,calls,sale}=await emptyPair();
  ctx.reload=async()=>({...check,now:-1});
  const card=await send(sale);
  assert.match(card,/未變更/);
  assert.match(await send(key(card,'重新查看購物車')),/購物車目前沒有商品/);
  assert.deepEqual(calls,[]);
});
it('a first add interrupted by a cart change does not write to the new selection',async()=>{
  const {send,ctx,auth,check,calls}=await emptyPair();
  ctx.reload=async()=>{auth.revision='private-updated';auth.mode='weekly';return check};
  assert.match(await send(add),/重新確認/);
  assert.deepEqual(calls,[]);
});
it('unverified price readback after an accepted add never claims nothing changed',async()=>{
  const {ctx,send,auth,regular,weekly,sale}=setup();
  auth.mode='regular';
  ctx.switchCart=createCartSessions()({ownerKey,regular,current:()=>auth,weekly:(e,c)=>{
    const result=weekly(e,c);auth.verified=false;return result;
  }});
  const card=await send(sale);
  assert.doesNotMatch(card,/未變更|重新查看購物車|NT\$/);
});

for (const stage of ['write','readback']) {
  it('acknowledgement lost at '+stage+' never encourages a repeated add',async()=>{
    const {send,ctx,regular,weekly,auth,open}=setup();
    let uncertain=false, writes=0;
    ctx.switchCart=createCartSessions()({ownerKey,weekly,current:()=>{
      if(uncertain && stage==='readback') throw Error('private-readback');
      return auth;
    },regular:(e,check)=>{
      const result=regular(e,check);
      if(e.data===add){
        writes++;
        uncertain=true;
        if(stage==='write') throw Error('private-timeout');
      }
      return result;
    }});
    const choice=key(await send(add),'加入一般購物車');
    const unknown=await send(choice,'uncertain');
    assert.match(unknown,/勿重複操作/);
    assert.doesNotMatch(unknown,/未變更|無法確認商品價格|NT\$|weekly_switch/);
    uncertain=false;
    assert.match(await send(choice,'uncertain'),/勿重複操作/);
    assert.match(await open(normal),/商品小計 NT\$160/);
    assert.equal(writes,1);
  });
}

it('two nodes receiving the same add event mutate the cart exactly once',async()=>{
  const {regular,weekly,auth,check}=setup();
  const receipts=createCartEventReceipts();
  let writes=0;
  const counted:typeof regular=(event,prices)=>{
    if(event.data===add) writes++;
    return regular(event,prices);
  };
  const node=()=>createCartSessions(receipts)({ownerKey,regular:counted,weekly,current:()=>auth});
  auth.mode='regular';
  const ctx=(switchCart:ReturnType<typeof node>)=>({ownerKey,eventId:'cross-node-add',
    weeklyCart:true,run:weekly,switchCart,reload:async()=>check});
  const input={value:add,type:'postback' as const};
  const [a,b]=await Promise.all([routeWeekly(input,ctx(node())),routeWeekly(input,ctx(node()))]);
  assert.equal(writes,1);
  assert.ok([a,b].some(card=>JSON.stringify(card).includes('商品小計')));
  assert.ok([a,b].some(card=>/已處理|勿重複操作/.test(JSON.stringify(card))));
});

it('completed add is not repeated by a different node after receipt restart',async()=>{
  const {regular,weekly,auth,check}=setup();
  let writes=0;
  const counted:typeof regular=(event,prices)=>{
    if(event.data===add) writes++;
    return regular(event,prices);
  };
  auth.mode='regular';
  const receipts=createCartEventReceipts();
  const first=createCartSessions(receipts)({ownerKey,regular:counted,weekly,current:()=>auth});
  const event={ownerKey,eventId:'restart-add',weeklyCart:true,run:weekly,
    switchCart:first,reload:async()=>check};
  assert.match(JSON.stringify(await routeWeekly({value:add,type:'postback'},event)),/商品小計/);
  const saved=receipts.close();
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  const second=createCartSessions(restored)({ownerKey,regular:counted,weekly,current:()=>auth});
  const replay=await routeWeekly({value:add,type:'postback'},{...event,switchCart:second});
  assert.match(JSON.stringify(replay),/已處理/);
  assert.equal(writes,1);
});

it('crash after reservation returns an uncertain card and never calls the cart',async()=>{
  const {regular,weekly,auth,check}=setup();
  let writes=0;
  const counted:typeof regular=(event,prices)=>{writes++;return regular(event,prices);};
  auth.mode='regular';
  const receipts=createCartEventReceipts();
  assert.equal(receipts.reserve(ownerKey,'crash-add','postback|'+add).kind,'accepted');
  const saved=receipts.close();
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  const switchCart=createCartSessions(restored)({ownerKey,regular:counted,weekly,current:()=>auth});
  const reply=await routeWeekly({value:add,type:'postback'},{ownerKey,eventId:'crash-add',
    weeklyCart:true,run:weekly,switchCart,reload:async()=>check});
  const card=JSON.stringify(reply);
  assert.match(card,/勿重複操作/);
  assert.doesNotMatch(card,/未變更|商品小計|weekly_switch/);
  assert.equal(writes,0);
});

