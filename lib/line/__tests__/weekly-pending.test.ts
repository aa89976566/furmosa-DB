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

type Attempt=PendingSnapshot['orders'][number];
function report(order:Attempt) {
  return {verified:true,ownerKey:order.ownerKey,generation:order.generation,
    orderId:order.id,paymentId:order.payment.id,receivedAt:95};
}
function transferring(reported=false) {
  const x=setup(), order:Attempt=x.order;
  order.payment.status='transfer';
  if (reported) order.payment.transferReport=report(order);
  return {...x,attempt:order};
}
const legacy='jd=shop_pay_transfer&id=private-payment';
const safe=(json:string)=>assert.doesNotMatch(json,/NT\$|末五碼|銀行|轉帳帳號|尚未付款|已付款|weekly_checkout|weekly_add|shop_pay_transfer/);
for(const command of ['重試轉帳','查看付款資訊','jd=shop_checkout',legacy]){
  it('separates transfer selection from receipt and settlement via '+command,async()=>{
    const x=transferring(),before=structuredClone(x.state);
    const menu=await x.send(command);
    safe(menu);
    assert.match(menu,/查看轉帳進度/);
    const [key]=picks(menu);
    assert.ok(key);
    const detail=await x.send(key);
    safe(detail);
    assert.match(detail,/已選擇銀行轉帳|已選擇轉帳/);
    assert.match(detail,/請勿重複轉帳/);
    assert.doesNotMatch(detail,/待人工核帳/);
    assert.match(detail,/jd=shop_support/);
    assert.equal(await x.send(key),detail);
    assert.deepEqual(x.state,before);
  });
}
it('invalidates earlier choices at each transfer stage and preserves the new cart',async()=>{
  const x=setup(),order:Attempt=x.order;
  const add=(await x.send('本週優惠')).match(/jd=weekly_add&[^"]+/)?.[0];
  assert.ok(add);
  await x.send(add);
  const cart=await x.send('jd=shop_cart');
  assert.match(cart,/商品小計 NT\$112\.50/);
  const ready=await x.choice();
  order.payment.status='transfer';
  const stale=await x.send(ready);
  safe(stale);
  assert.match(stale,/weekly_refresh/);
  const transfer=await x.choice('jd=weekly_refresh');
  assert.notEqual(transfer,ready);
  order.payment.transferReport=report(order);
  assert.match(await x.send(transfer),/已失效/);
  const reported=await x.choice('jd=weekly_refresh');
  assert.notEqual(reported,transfer);
  const details=await x.send(reported);
  safe(details);
  assert.match(details,/待人工核帳/);
  assert.match(details,/請勿重複轉帳/);
  order.status='paid';
  assert.match(await x.send(reported),/已失效/);
  assert.equal(await x.send('jd=shop_cart'),cart);
});
it('keeps the original transfer separate from other unpaid amounts after reordering',async()=>{
  const x=many(),first:Attempt=x.rows[0];
  first.payment.status='transfer';
  first.payment.transferReport={...report(first),receivedAt:x.state.now};
  const menu=await x.send('繼續結帳');
  safe(menu);
  const keys=picks(menu);
  assert.equal(keys.length,2);
  x.rows.reverse();
  assert.match(await x.send(keys[0]),/NT\$510/);
  assert.match(await x.send(keys[1]),/待人工核帳/);
  assert.deepEqual(picks(await x.send(legacy+'-0')),[keys[1]]);
});
for (const [name,change] of Object.entries({
  owner:{ownerKey:'other'},order:{orderId:'other'},payment:{paymentId:'other'},
  generation:{generation:'6'},unverified:{verified:false},future:{receivedAt:101},
  invalid:{receivedAt:-1}
})){
  it('never treats mismatched report evidence as received — '+name,async()=>{
    const x=transferring(true);
    Object.assign(x.attempt.payment.transferReport!,change);
    const json=await x.send(legacy);
    safe(json);
    assert.match(json,/重新查看清單/);
    assert.doesNotMatch(json,/待人工核帳|沒有商品|weekly_pending/);
  });
}
it('a ready attempt with a report cannot offer an unpaid amount',async()=>{
  const x=transferring(true);
  x.pay.status='ready';
  const json=await x.send('重試轉帳');
  safe(json);
  assert.equal(picks(json).length,0);
});
for(const entry of [legacy+'&id=other','jd=shop_pay_transfer&id=old','jd=shop_pay_transfer','重試轉帳']){
  it('does not fall through to the current cart on expired or invalid transfer — '+entry,async()=>{
    const x=transferring();
    x.state.now=x.pay.expiresAt;
    let reads=0;
    x.ctx.reload=async()=>{reads++;throw Error('unexpected new cart')};
    const json=await x.send(entry);
    safe(json);
    assert.match(json,/重新查看清單/);
    assert.equal(reads,0);
  });
}
it('transfer retry never selects an unrelated ready order when the transfer expired',async()=>{
  const x=many();
  x.rows[0].payment.status='transfer';
  x.rows[0].payment.expiresAt=x.state.now;
  const json=await x.send('重試轉帳！');
  assert.equal(picks(json).length,0);
  assert.match(json,/請勿重複轉帳/);
  assert.equal(picks(await x.send('繼續結帳')).length,1);
});
it('transfer-only paging keeps unrelated orders out and labels compact',async()=>{
  const x=many(7);
  for(const row of x.rows.slice(0,5)) row.payment.status='transfer';
  const page=await x.send('重試轉帳');
  assert.match(page,/jd=weekly_pending&transfers=2/);
  const last=await x.send('jd=weekly_pending&transfers=2');
  assert.equal(new Set([...picks(page),...picks(last)]).size,5);
  assert.doesNotMatch(page+last,/查看待付款訂單/);
  for(const label of (page+last).matchAll(/"label":"([^"]+)"/g)) assert.ok(label[1].length<=20);
  x.rows[0].status='paid';
  assert.equal(picks(await x.send('jd=weekly_pending&transfers=2')).length,0);
});
it('keeps the retry button transfer-only even after a lookup error',async()=>{
  const x=many(),pending=x.ctx.pending;
  x.rows[0].payment.status='transfer';
  x.ctx.pending=async()=>{throw Error('mock')};
  const first=await x.send('重試轉帳');
  assert.match(first,/jd=weekly_refresh&scope=transfer/);
  x.ctx.pending=pending;
  x.rows[0].status='paid';
  const retry=await x.send('jd=weekly_refresh&scope=transfer');
  assert.match(retry,/jd=weekly_refresh&scope=transfer/);
  assert.doesNotMatch(retry,/jd=weekly_refresh"|查看待付款訂單|weekly_pending/);
});

function opened(){
  const x=setup();
  x.pay.status='card_open';
  return x;
}
for(const entry of ['繼續結帳','查看付款資訊','jd=shop_checkout',legacy]){
  it('reviews an open card page without another payment action via '+entry,async()=>{
    const x=opened(), before=structuredClone(x.state);
    const menu=await x.send(entry);
    assert.match(menu,/查看刷卡進度/);
    safe(menu);
    const [key]=picks(menu);
    const review=await x.send(key);
    safe(review);
    assert.match(review,/刷卡結果尚未確認/);
    assert.match(review,/請勿重複付款/);
    assert.match(review,/jd=shop_support/);
    assert.doesNotMatch(review,/已選擇轉帳|待人工核帳|已扣款|付款成功/);
    assert.equal(await x.send(key),review);
    assert.deepEqual(x.state,before);
  });
}
it('separates open card, ready and transfer reviews across reordering and retry',async()=>{
  const x=many(3);
  x.rows[2].payment.status='card_open';
  x.rows[1].payment.status='transfer';
  const keys=picks(await x.send('繼續結帳'));
  assert.equal(keys.length,3);
  x.rows.reverse();
  assert.deepEqual(picks(await x.send('重試轉帳')),[keys[1]]);
  assert.match(await x.send(keys[0]),/刷卡結果尚未確認/);
  assert.match(await x.send(keys[1]),/已選擇轉帳/);
  assert.match(await x.send(keys[2]),/NT\$510/);
});
it('invalidates old buttons while switching between the card page and a new cart',async()=>{
  const x=setup();
  const add=(await x.send('本週優惠')).match(/jd=weekly_add&[^"]+/)?.[0];
  assert.ok(add);
  await x.send(add);
  const cart=await x.send('jd=shop_cart');
  assert.match(cart,/NT\$112\.50/);
  const ready=await x.choice();
  x.pay.status='card_open';
  assert.match(await x.send(ready),/已失效/);
  const key=await x.choice('jd=weekly_refresh');
  assert.notEqual(key,ready);
  assert.match(await x.send(key),/刷卡結果尚未確認/);
  x.order.status='paid';
  assert.match(await x.send(key),/已失效/);
  assert.equal(await x.send('jd=shop_cart'),cart);
});
for(const reason of ['expired','cancelled','amount','conflicting report']){
  it('never substitutes a new cart for unresolved card status — '+reason,async()=>{
    const x=opened();
    if(reason==='expired') x.state.now=x.pay.expiresAt;
    if(reason==='cancelled') x.order.active=false;
    if(reason==='amount') x.pay.dueMinor++;
    if(reason==='conflicting report') (x.order as Attempt).payment.transferReport=report(x.order);
    let reloads=0;
    x.ctx.reload=async()=>{reloads++;throw Error('cart fallback')};
    const json=await x.send('查看付款資訊');
    assert.equal(reloads,0);
    assert.match(json,/請勿重複付款/);
    assert.equal(picks(json).length,0);
    safe(json);
  });
}
it('does not reveal open card status on loss of identity',async()=>{
  const x=opened(),key=await x.choice();
  x.state.verified=false;
  assert.doesNotMatch(await x.send(key),/刷卡|信用卡|NT\$/);
});
it('rechecking an expired open page does not imply failure or switch to checkout',async()=>{
  const x=opened();
  x.state.now=x.pay.expiresAt;
  const json=await x.send('jd=weekly_refresh');
  safe(json);
  assert.match(json,/請勿重複付款/);
  assert.doesNotMatch(json,/付款失敗|已失敗|沒有商品/);
});
