import { approved, start } from './weekly-fixture';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { routeWeekly } from '../weekly-router';
import { simulateWeeklyCart } from '../weekly-cart';
import type { PendingSnapshot } from '../weekly-pending';

function setup(){
  const ownerKey='private-owner';
  const pay={id:'private-payment',ownerKey,orderId:'private-order',status:'ready',
    expiresAt:120,dueMinor:51000,nonce:'b'.repeat(64)};
  const order={id:pay.orderId,ownerKey,generation:'7',active:true,status:'unpaid',
    currency:'TWD',dueMinor:51000,payment:pay};
  const state:PendingSnapshot={verified:true,ownerKey,generation:'7',now:100,orders:[order]};
  let count=0;
  const ctx={ownerKey,weeklyCart:true,run:simulateWeeklyCart(ownerKey),pending:async()=>state,
    reload:async()=>({snapshot:approved(),now:start,compatible:true,units:new Map<string,number>([['51',3]])})};
  async function send(value:string){
    const out=await routeWeekly({type:value.startsWith('jd=')?'postback':'text',value},
      {...ctx,eventId:'req'+ ++count});
    assert.equal(out?.type,'flex');
    const json=JSON.stringify(out);
    assert.doesNotMatch(json,/private-|bbbbbbbbbbbbbbb|"uri"|shop_pay_transfer/);
    return json;
  }
  async function choice(value='繼續結帳'){
    const json=await send(value);
    assert.match(json,/查看新購物車/);
    assert.doesNotMatch(json,/510/);
    const key=json.match(/jd=weekly_pending&rev=[a-f0-9]{64}/)?.[0];
    assert.ok(key);
    return key;
  }
  return {state,order,pay,ctx,send,choice};
}
for(const command of ['繼續結帳！','jd=shop_checkout','jd=shop_pay_transfer&id=private-payment']){
  it('separates cart and order for '+command,async()=>{
    const {state,send,choice}=setup(), before=structuredClone(state);
    const key=await choice(command);
    assert.match(await send('jd=shop_cart'),/沒有商品/);
    assert.match(await send(key),/原訂單待付 NT\$510/);
    assert.match(await send(key),/尚未付款/);
    assert.deepEqual(state,before);
  });
}
const cases:[string,(x:ReturnType<typeof setup>)=>void][]=[
  ['identity lost',x=>x.state.verified=false],
  ['binding changed',x=>x.state.generation='8'],
  ['new binding and new authorization',x=>x.order.generation=x.state.generation='8'],
  ['payment owner mismatch',x=>x.pay.ownerKey='someone'],
  ['order owner mismatch',x=>x.order.ownerKey='someone'],
  ['other order',x=>x.pay.orderId='other'],
  ['already paid',x=>x.order.status='paid'],
  ['cancelled',x=>x.order.active=false],
  ['payment replaced',x=>x.pay.id='replacement'],
  ['expired',x=>x.state.now=x.pay.expiresAt],
  ['amount changed',x=>x.order.dueMinor=x.pay.dueMinor=60000],
  ['amount mismatch',x=>x.order.dueMinor++],
  ['duplicate orders',x=>x.state.orders=[x.order,x.order]],
  ['read error',x=>x.ctx.pending=async()=>{throw Error('private-error')}],
];
for(const [name,change] of cases) it('blocks stale review on '+name,async()=>{
  const x=setup(), key=await x.choice();
  change(x);
  assert.doesNotMatch(await x.send(key),/待付|NT\$|weekly_pending/);
});
it('does not trust an old transfer id or a modified review',async()=>{
  const x=setup(), key=await x.choice();
  assert.doesNotMatch(await x.send('jd=shop_pay_transfer&id=old'),/待付/);
  assert.doesNotMatch(await x.send(key+'&price=1'),/待付/);
});
it('preserves new promotional units and total across independent pending review',async()=>{
  const x=setup();
  const add=(await x.send('本週優惠')).match(/jd=weekly_add&[^"]+/)?.[0];
  assert.ok(add);
  await x.send(add);
  const before=await x.send('jd=shop_cart');
  assert.match(before,/商品小計 NT\$112\.50/);
  const key=await x.choice();
  const invoice=await x.send(key);
  assert.match(invoice,/原訂單待付 NT\$510/);
  assert.doesNotMatch(invoice,/112\.50/);
  assert.equal(await x.send('jd=shop_cart'),before);
});
