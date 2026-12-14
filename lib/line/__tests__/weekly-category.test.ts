import { it } from 'node:test';
import assert from 'node:assert/strict';
import { routeWeekly } from '../weekly-router';
import { simulateWeeklyCart } from '../weekly-cart';
import { approved, photo, start } from './weekly-fixture';

const categories=['treats','toys','gifts','lifestyle','budget','snacks','care','gifts_custom'];
const regular=(category:string)=>'jd=shop_add&variant=62&category='+category;
function button(card:string,action:string){
  const key=[...card.matchAll(/"data":"([^"]+)"/g)].map(m=>m[1]).find(k=>k.startsWith('jd='+action+'&'));
  assert.ok(key);
  return key;
}
async function cart(){
  const item={productId:'6',variantId:'62',title:'一般商品',variantTitle:'單件',priceMinor:8050,
    stock:2,eligible:true,currency:'TWD',imageUrl:photo,categories:[...categories]};
  const check={snapshot:approved(),now:start,compatible:true,units:new Map([['51',3],['62',2]]),catalog:[item]};
  const run=simulateWeeklyCart('demo');
  let seq=0;
  async function send(value:string,eventId='e'+ ++seq){
    const out=await routeWeekly({type:value.startsWith('jd=')?'postback':'text',value},
      {ownerKey:'demo',eventId,weeklyCart:true,run,reload:async()=>check});
    assert.equal(out?.type,'flex');
    const card=JSON.stringify(out);
    assert.doesNotMatch(card,/原價加入|"uri"|shop_pay_transfer|unitCost/);
    return card;
  }
  await send(button(await send('本週優惠'),'weekly_add'));
  return {send,item,check};
}
for(const category of categories) it('checks mixed subtotal for '+category,async()=>{
  const {send}=await cart();
  const mixed=await send(regular(category));
  assert.match(mixed,/商品原價 NT\$205\.50/);
  assert.match(mixed,/本週優惠 −NT\$12\.50/);
  const review=await send(button(mixed,'weekly_checkout'));
  assert.match(review,/商品小計 NT\$193"/);
  assert.match(review,/未送出訂單/);
});
it('requires server category membership and rejects special offers or extra amounts',async()=>{
  const {send,item}=await cart();
  item.categories=['toys'];
  for(const category of ['care','christmas','five_pack','group_buy','unknown','toys&price=1']){
    assert.doesNotMatch(await send(regular(category)),/一般商品/);
  }
  assert.match(await send('jd=shop_cart'),/商品小計 NT\$112\.50/);
});
it('retains the original event for replay and conflict detection',async()=>{
  const {send}=await cart();
  assert.match(await send(regular('care'),'repeat'),/一般商品/);
  assert.match(await send(regular('care'),'repeat'),/已處理/);
  assert.match(await send(regular('toys'),'repeat'),/重新確認操作/);
});
it('checks price changes again after confirmation and blocks inventory loss',async()=>{
  const {send,item}=await cart();
  const mixed=await send(regular('care'));
  item.priceMinor=9050;
  const updated=await send(button(mixed,'weekly_checkout'));
  assert.match(updated,/重新確認/);
  const confirmed=await send(button(updated,'weekly_confirm'));
  assert.match(confirmed,/商品小計 NT\$203"/);
  item.stock=0;
  assert.match(await send(button(confirmed,'weekly_checkout')),/可售數量不足/);
});
it('routes old checkout commands to reprice without changing transfer state',async()=>{
  const {send,item}=await cart();
  await send(regular('toys'));
  item.priceMinor=9050;
  for(const value of ['繼續結帳！','我想結帳','我要結帳','恢復結帳','查看付款資訊','重試轉帳','確認金額，繼續結帳','jd=shop_pay_transfer&id=demo','jd=shop_checkout']){
    assert.match(await send(value),/價格或優惠已更新/);
  }
});
it('preserves independent pending payment handlers outside weekly carts',async()=>{
  for(const value of ['查看付款資訊','繼續結帳','jd=shop_pay_transfer&id=demo']){
    const result=await routeWeekly({type:value.startsWith('jd=')?'postback':'text',value},
      {ownerKey:'demo',eventId:'unused',weeklyCart:false,run:simulateWeeklyCart('demo'),
        reload:async()=>{throw Error('must not reload')}});
    assert.equal(result,null);
  }
});
