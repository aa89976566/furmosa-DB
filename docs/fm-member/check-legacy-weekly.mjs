// Node 24.24. Argument: a trusted checkout of DB main containing #763.
// Exercise the actual menu and builders with synthetic products only.
// No webhook, network access, shop mutations, or real LINE messages.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';

if (!process.argv[2]) throw Error('Supply the trusted main checkout directory');
const external=path=>pathToFileURL(resolve(process.argv[2],path));
const menu=JSON.parse(readFileSync(external('scripts/line-menu-20261214/shop.json'),'utf8'));
const hook=registerHooks({resolve(id,ctx,next) {
  return next(/^\.{1,2}\/(shop-catalog|weekly-[a-z-]+|shop-checkout-input)$/.test(id)?id+'.ts':id,ctx);
}});
const {weeklyProducts}=await import(external('lib/line/shop-catalog.ts'));
const flex=await import(external('lib/line/shop-flex.ts'));
const {routeWeekly}=await import('../../lib/line/weekly-router.ts');
const {simulateWeeklyCart}=await import('../../lib/line/weekly-cart.ts');
const {approved,photo,start,week}=await import('../../lib/line/__tests__/weekly-fixture.ts');
hook.deregister();

function actions(value) {
  if (!value || typeof value!=='object') return [];
  return value.type==='postback' ? [value] : Object.values(value).flatMap(actions);
}
function get(message,prefix) {
  const button=actions(message).find(a=>a.data.startsWith('jd='+prefix));
  assert.ok(button,'Missing postback '+prefix);
  return button.data;
}
function legacy(id='51') {
  const [item]=weeklyProducts({version:1,currency:'TWD',label:'舊版零食活動',ends:'',rate:10,
    products:[{id:'5',title:'舊商品名稱',handle:'demo',image:{src:photo},
      variants:[{id,title:'1 包',price:300,available:true}]}]},start);
  assert.ok(item);
  return {list:flex.buildShopProductMessages('weekly',[item]),
    detail:flex.buildShopProductDetailMessages(item,'weekly')};
}

function setup() {
  const ctx={ownerKey:'mock',weeklyCart:false,run:simulateWeeklyCart('mock')};
  const check={snapshot:approved(),now:start,compatible:true,units:new Map([['51',3]])};
  let index=0;
  async function send(value,type='postback',eventId='event-'+ ++index) {
    const reply=await routeWeekly({type,value},{...ctx,eventId,reload:async()=>check});
    assert.equal(reply?.type,'flex','Legacy dispatch must not receive weekly traffic');
    assert.doesNotMatch(JSON.stringify(reply),/"uri"|weekly-deals|原價加入|舊商品名稱|舊版零食活動|NT\$300|NT\$270|internal-only/);
    return reply;
  }
  async function empty() {
    ctx.weeklyCart=true;
    assert.match(JSON.stringify(await send('jd=shop_cart')),/沒有商品/);
  }
  return {ctx,check,send,empty};
}

const menuData=get(menu,'shop_weekly');
const homeData=get(flex.buildShopHomeMessages(),'shop_weekly');
const quickData=get(flex.shopCategoryQuickReplies(),'shop_category&category=weekly');
for(const [label,data,type] of [['rich menu',menuData],['shopping home',homeData],
    ['quick replies',quickData],['text','本週優惠','text']]) {
  test(label+' opens the same native list, photo, add and checkout review',async()=>{
    const {ctx,send}=setup();
    const list=await send(data,type);
    assert.equal(list.contents.type,'carousel');
    const hero=list.contents.contents[0].hero;
    assert.equal(hero.url,photo);
    const detail=await send(hero.action.data);
    assert.match(detail.altText,/商品詳情/);
    const cart=await send(get(detail,'weekly_add&'));
    ctx.weeklyCart=true;
    assert.match(JSON.stringify(cart),/NT\$112\.50/);
    const review=await send(get(cart,'weekly_checkout&'));
    assert.match(JSON.stringify(review),/NT\$112\.50/);
  });
}

const {list,detail}=legacy();
for(const [label,value] of [['list add',get(list,'shop_add&')],['detail add',get(detail,'shop_add&')],
    ['old photo',get(list,'shop_product&')]]) {
  test(label+' requires explicit confirmation before any write, even on replay',async()=>{
    const {send,empty}=setup();
    const prompt=await send(value,'postback','old-delivery');
    assert.match(prompt.altText,/重新確認/);
    assert.match(JSON.stringify(prompt),/優惠價 NT\$112\.50/);
    await send(value,'postback','old-delivery');
    await empty();
    const add=get(prompt,'weekly_add&');
    const cart=await send(add,'postback','confirmed');
    assert.match(JSON.stringify(cart),/NT\$112\.50/);
    await send(add,'postback','confirmed');
    const after=JSON.stringify(await send('jd=shop_cart'));
    assert.match(after,/NT\$112\.50/);assert.doesNotMatch(after,/NT\$225/);
  });
}
test('price change during confirmation requires a second new decision',async()=>{
  const {send,check,empty}=setup();
  const first=await send(get(list,'shop_add&'));
  check.snapshot=approved(150);
  const next=await send(get(first,'weekly_add&'));
  assert.match(JSON.stringify(next),/NT\$135/);
  await empty();
  const confirm=get(next,'weekly_add&');
  assert.notEqual(confirm,get(first,'weekly_add&'));
  const cart=await send(confirm);
  assert.match(JSON.stringify(cart),/商品小計 NT\$135"/);
});
test('unlisted variant on old card cannot become an add or a regular-price fallback',async()=>{
  const {send,empty}=setup();
  const reply=await send(get(legacy('52').list,'shop_add&'));
  assert.match(reply.altText,/失效/);
  assert.doesNotMatch(JSON.stringify(reply),/jd=weekly_add/);
  await empty();
});
for(const [label,change] of [['expired',x=>x.now+=week],['absent',x=>x.snapshot=null]]) {
  test(label+' campaign never substitutes a five-pack offer or regular add',async()=>{
    const {send,check}=setup();change(check);
    for(const input of [menuData,quickData,get(list,'shop_add&')]) {
      const reply=await send(input);
      assert.match(reply.altText,/目前沒有/);
      assert.ok(get(reply,'shop_browse'));
      assert.doesNotMatch(JSON.stringify(reply),/五包|5 包|jd=weekly_add|jd=shop_add/);
    }
  });
}

for (const [label,change,reason] of [
  ['out of stock',x=>x.units.set('51',0),/數量不足/],
  ['combination not approved',x=>x.compatible=false,/併用條件/],
  ['withdrawn',x=>x.snapshot=null,/無法確認/],
]) test('confirmation reloads eligibility after repricing: '+label,async()=>{
  const {send,check,empty}=setup();
  const old=await send(get(detail,'shop_add&'));
  check.snapshot=approved(150);
  const updated=await send(get(old,'weekly_add&'));
  change(check);
  const reply=await send(get(updated,'weekly_add&'));
  assert.match(reply.altText,reason);
  assert.doesNotMatch(JSON.stringify(reply),/jd=weekly_add|核對結帳商品/);
  await empty();
});
test('a second price change requires a distinct postback and writes nothing',async()=>{
  const {send,check,empty}=setup();
  const old=await send(get(list,'shop_add&'));
  check.snapshot=approved(150);
  const first=await send(get(old,'weekly_add&'));
  check.snapshot=approved(160);
  const second=await send(get(first,'weekly_add&'));
  assert.match(JSON.stringify(second),/優惠價 NT\$144/);
  assert.notEqual(get(first,'weekly_add&'),get(second,'weekly_add&'));
  await empty();
});
test('a regular product postback remains with the ordinary dispatcher',async()=>{
  const {ctx,check}=setup();
  const [item]=weeklyProducts({version:1,currency:'TWD',label:'測試',ends:'',rate:0,
    products:[{id:'6',title:'一般商品',handle:'normal',image:{src:photo},
      variants:[{id:'62',title:'1 包',price:200,available:true}]}]},start);
  const data=get(flex.buildShopProductMessages('all',[item]),'shop_add&');
  assert.equal(await routeWeekly({type:'postback',value:data},{...ctx,eventId:'normal',reload:async()=>check}),null);
});
