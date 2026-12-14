import assert from 'node:assert/strict';
import { it } from 'node:test';
import { routeWeekly } from '../weekly-router';
import { simulateWeeklyCart } from '../weekly-cart';
import { approved, start, week } from './weekly-fixture';

function setup() {
  let seq=0;
  const check={snapshot:approved(),now:start,compatible:true,units:new Map([['51',3]])};
  const ctx={ownerKey:'test',weeklyCart:false,run:simulateWeeklyCart('test'),reload:async()=>check};
  async function send(value:string,type:'text'|'postback'='postback',eventId='e'+ ++seq) {
    const response=await routeWeekly({type,value},{...ctx,eventId});
    assert.equal(response?.type,'flex');
    const json=JSON.stringify(response);
    assert.doesNotMatch(json,/"uri"|原價加入|internal-only|unitCost|discountId/);
    return json;
  }
  return {ctx,check,send};
}
function action(json:string,key:string,suffix=''){
  const found=[...json.matchAll(/"data":"([^"]+)"/g)].map(m=>m[1]).find(k=>k.startsWith('jd='+key+'&') && k.endsWith(suffix));
  assert.ok(found);
  return found;
}
for(const input of ['本週優惠','再看一次本週優惠','jd=shop_weekly','jd=shop_category&category=weekly','jd=shop_more&category=weekly&page=2']){
  it('handles '+input,async()=>{
    const {send}=setup();
    const card=await send(input,input.startsWith('jd=')?'postback':'text');
    assert.match(card,/carousel/);
    assert.match(await send(action(card,'weekly_detail')), /商品詳情/);
  });
}
it('reloads through add, retry, cart edit and checkout',async()=>{
  const {send,ctx}=setup();
  const add=action(await send('jd=shop_weekly'),'weekly_add');
  const cart=await send(add,'postback','repeat');
  assert.match(cart,/NT\$112.50/);
  ctx.weeklyCart=true;
  assert.match(await send(add,'postback','repeat'),/已處理/);
  const two=await send(action(await send('jd=shop_cart'),'weekly_qty','&to=2'));
  assert.match(await send(action(two,'weekly_checkout')), /NT\$225/);
  assert.match(await send('jd=shop_checkout'),/核對結帳商品/);
});
it('blocks old adds and ambiguous categories before legacy dispatch',async()=>{
  const {send,ctx}=setup();
  const old='jd=shop_add&variant=51&category=weekly';
  assert.match(await send(old),/重新確認/);
  assert.match(await send(old+'&category=all'),/重新查看/);
  assert.match(await send('jd=shop_add&category=all&category=%77eekly'),/重新查看/);
  ctx.weeklyCart=true;
  assert.match(await send('購物車','text'),/沒有商品/);
});
it('does not fall back on expired offers or source failure',async()=>{
  const {send,check,ctx}=setup();
  const add=action(await send('jd=shop_weekly'),'weekly_add');
  check.now+=week;
  assert.doesNotMatch(await send(add),/核對結帳商品/);
  assert.match(await send('jd=shop_weekly'),/目前沒有/);
  ctx.reload=async()=>{throw Error('internal-only')};
  assert.match(await send(add),/無法確認/);
  assert.match(await send('本週優惠','text'),/無法確認/);
});
it('leaves unrelated traffic untouched',async()=>{
  const {ctx}=setup();
  for(const value of ['jd=shop_cart','jd=shop_browse','jd=shop_add&variant=51&category=all','jd=shop_category&category=christmas']){
    assert.equal(await routeWeekly({type:'postback',value},{...ctx,eventId:'e'}),null);
  }
});
it('keeps regular adds in an existing weekly cart and rejects price injection',async()=>{
  const {send,ctx}=setup();
  const add=action(await send('jd=shop_weekly'),'weekly_add');
  assert.match(await send(add+'&price=1'),/重新查看/);
  assert.match(await send(add),/核對結帳商品/);
  ctx.weeklyCart=true;
  assert.match(await send('jd=shop_add&variant=51&category=all'),/重新確認操作/);
  assert.match(await send('jd=shop_cart'),/NT\$112.50/);
});
