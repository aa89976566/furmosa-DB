// Private W2 test child. Only the local test parent opens this IPC channel.
// This fixture models one SKU on one host. No API credentials, network or app database.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {once} from 'node:events';
import {join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';

if (!process.send) throw Error('Run check-atomic-receipts.mjs instead');
const hook=registerHooks({resolve(id,ctx,next) {
  return next(/^\.\.?\/(weekly-[a-z-]+|shop-checkout-input)$/.test(id)?id+'.ts':id,ctx);
}});
const {routeWeekly}=await import('../../lib/line/weekly-router.ts');
const {simulateWeeklyCart}=await import('../../lib/line/weekly-cart.ts');
const {createCartSessions}=await import('../../lib/line/weekly-switch.ts');
const {cartReceiptIdentity}=await import('../../lib/line/weekly-receipts.ts');
const {approved,start}=await import('../../lib/line/__tests__/weekly-fixture.ts');
hook.deregister();

const digest=value=>createHash('sha256').update(value).digest('hex');
const [{dir,job}]=await once(process,'message');
assert.equal(dirname(dir),tmpdir());
assert.match(basename(dir),/^fm-receipt-[a-zA-Z0-9]{6}$/);
const db=new DatabaseSync(join(dir,'fixture.sqlite'));
db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
function locked(apply) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out=apply();
    if (out?.then) throw Error('synchronous operations only');
    db.exec('COMMIT');
    return out;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function pending(token) {
  return !!db.prepare("SELECT 1 FROM receipts WHERE token=? AND state='pending'").get(digest(token));
}
function move(token,state) {
  return db.prepare("UPDATE receipts SET state=?,token=NULL WHERE token=? AND state='pending'")
    .run(state,digest(token)).changes===1;
}
const receipts={
  reserve(owner,event,data) {
    const key=cartReceiptIdentity(owner,event,data);
    if (!key) return {kind:'unavailable'};
    return locked(()=>{
      const token=randomUUID();
      const saved=db.prepare("INSERT INTO receipts VALUES(?,?,?,'pending') ON CONFLICT(event) DO NOTHING")
        .run(key.receipt,key.signature,digest(token));
      if (saved.changes===1) return {kind:'accepted',token};
      const prior=db.prepare('SELECT signature,state FROM receipts WHERE event=?').get(key.receipt);
      if (prior.signature!==key.signature) return {kind:'conflict'};
      return {kind:prior.state==='done'?'duplicate':'uncertain'};
    });
  },
  pending,
  finish:token=>move(token,'done'),
  markUncertain:token=>move(token,'uncertain'),
  commitWithCart(token,apply) {
    const value=locked(()=>{
      if (!pending(token)) throw Error('lost reservation');
      const result=apply();
      if (job.crash==='during') process.exit(72);
      if (!move(token,'done')) throw Error('lost receipt');
      if (job.crash==='beforeCommit') process.exit(73);
      return result;
    });
    if (job.crash==='after') process.exit(74);
    return value;
  },
};

const ownerKey=job.owner??'fixture-owner';
const eventId=job.event??'fixture-event';
const snapshot=approved();
const add='jd=weekly_add&rev='+snapshot[2].revision+'&product=5&variant=51';
const check={snapshot,now:start,compatible:true,units:new Map([['51',3]])};
const state=()=>db.prepare('SELECT * FROM cart WHERE owner=?').get(digest(ownerKey));
const current=()=>{
  const row=state();
  return row && {verified:row.active===1,ownerKey,revision:String(row.version),
    mode:row.units?'weekly':'empty'};
};
// Rebuild only this single fixture line, using the existing cart for all pricing
// and stock decisions. No claim is made about arbitrary carts or checkout.
let writes=0;
function weekly(event,prices) {
  assert.ok(db.isTransaction);
  const old=state();
  const run=simulateWeeklyCart(ownerKey);
  for (let i=0;i<old.units;i++)
    assert.equal(run({ownerKey,eventId:'seed-'+i,data:add},prices).kind,'cart');
  const result=run(event,prices);
  if (result.kind==='cart' && event.data===add) {
    const line=result.quote.items[0];
    assert.equal(line.quantity,old.units+1);
    const updated=db.prepare('UPDATE cart SET units=?,version=version+1 WHERE owner=? AND version=? AND active=1')
      .run(line.quantity,digest(ownerKey),old.version);
    if (updated.changes!==1) throw Error('binding or cart changed');
    writes++;
  }
  return result;
}
const switchCart=createCartSessions(receipts)({ownerKey,current,weekly,
  regular:()=>{throw Error('regular cart not part of this test')}});
const resume=async label=>{
  const next=once(process,'message');
  process.send({stage:label});
  const [msg]=await next;
  assert.equal(msg,'go');
};
await resume('ready');
const reply=await routeWeekly({type:'postback',value:job.data??add},{
  ownerKey,eventId,switchCart,weeklyCart:true,run:weekly,
  reload:async()=>{
    if (job.crash==='before') process.exit(71);
    if (job.pause) await resume('reserved');
    return check;
  },
});
db.close();
process.send({stage:'done',label:reply?.altText,writes});
process.disconnect();
