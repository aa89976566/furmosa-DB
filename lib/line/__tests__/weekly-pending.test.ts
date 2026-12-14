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

function many(n=2){
  const x=setup();
  const rows=Array.from({length:n},(_,i)=>{
    const id='private-order-'+i;
    return {...x.order,id,createdAt:start+i*60000,payment:{...x.pay,orderId:id,
      id:'private-payment-'+i,nonce:(i+1).toString(16).padStart(64,'0'),expiresAt:start+3600000}};
  });
  x.state.now=start+1800000;
  x.state.orders=rows;
  return {...x,rows};
}
const picks=(json:string)=>[...json.matchAll(/jd=weekly_pending&rev=[a-f0-9]{64}/g)].map(m=>m[0]);
it('distinguishes equal totals after reordering without exposing keys',async()=>{
  const x=many();
  const menu=await x.send('繼續結帳');
  const keys=picks(menu);
  assert.equal(new Set(keys).size,2);
  assert.match(menu,/12\/14 09:01/);
  x.rows.reverse();
  assert.deepEqual(picks(await x.send('繼續結帳')),keys);
  assert.match(await x.send(keys[0]),/12\/14 09:01/);
  assert.match(await x.send(keys[1]),/12\/14 09:00/);
});
it('does not substitute a remaining order after payment',async()=>{
  const x=many(),keys=picks(await x.send('繼續結帳'));
  assert.equal(keys.length,2);
  x.rows[1].status='paid';
  assert.doesNotMatch(await x.send(keys[0]),/NT\$|待付/);
  assert.deepEqual(picks(await x.send('繼續結帳')),[keys[1]]);
  assert.match(await x.send(keys[1]),/NT\$510/);
});
it('scopes old transfer buttons to the original payment',async()=>{
  const x=many();
  const keys=picks(await x.send('繼續結帳'));
  assert.equal(keys.length,2);
  assert.deepEqual(picks(await x.send('jd=shop_pay_transfer&id=private-payment-0')),[keys[1]]);
  x.rows[0].payment.expiresAt=x.state.now;
  assert.equal(picks(await x.send('jd=shop_pay_transfer&id=private-payment-0')).length,0);
});
it('rejects duplicate payment references, wrong owners and revoked sessions',async()=>{
  for(const field of ['duplicate','owner','session']){
    const x=many(),keys=picks(await x.send('繼續結帳'));
    assert.equal(keys.length,2);
    if(field==='duplicate') x.rows[0].payment.id=x.rows[1].payment.id;
    if(field==='owner') x.rows[0].ownerKey='other';
    if(field==='session') x.state.verified=false;
    assert.doesNotMatch(await x.send(keys[0]),/NT\$|待付/);
    assert.equal(picks(await x.send('繼續結帳')).length,0);
  }
});
it('paginates without repeating entries and returns to the first page',async()=>{
  const x=many(6), first=await x.send('繼續結帳');
  assert.match(first,/jd=weekly_pending&page=2/);
  const last=await x.send('jd=weekly_pending&page=2');
  assert.equal(new Set([...picks(first),...picks(last)]).size,6);
  assert.match(last,/jd=weekly_pending&page=1/);
  assert.equal(picks(await x.send('jd=weekly_pending&page=3')).length,0);
});
it('refreshes only on explicit request and rechecks authorization',async()=>{
  const x=many();
  const keys=picks(await x.send('繼續結帳'));
  x.rows[1].status='paid';
  const stale=await x.send(keys[0]);
  assert.match(stale,/jd=weekly_refresh/);
  assert.doesNotMatch(stale,/NT\$|weekly_pending/);
  assert.deepEqual(picks(await x.send('jd=weekly_refresh')),[keys[1]]);
  x.state.verified=false;
  assert.doesNotMatch(await x.send('jd=weekly_refresh'),/NT\$|weekly_pending|weekly_refresh/);
});
