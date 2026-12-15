// Run with Node 24.24: node docs/fm-member/check-atomic-receipts.mjs
// Each case owns a temporary SQLite file. The child processes use independent
// connections. Nothing here opens the application's database or sends messages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

const owner=name=>createHash('sha256').update(name).digest('hex');
function lab(t) {
  const dir=mkdtempSync(join(tmpdir(),'fm-receipt-'));
  const db=new DatabaseSync(join(dir,'fixture.sqlite'));
  const workers=new Set();
  t.after(async()=>{
    await Promise.all([...workers].map(async child=>{
      const exit=once(child,'exit');
      child.kill();
      await exit;
    }));
    db.close();
    rmSync(dir,{recursive:true,force:true});
  });
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE receipts(event TEXT PRIMARY KEY,signature TEXT NOT NULL,token TEXT UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('pending','done','uncertain')),
      CHECK((state='pending')=(token IS NOT NULL))) STRICT;
    CREATE TABLE cart(owner TEXT PRIMARY KEY,units INTEGER NOT NULL,
      version INTEGER NOT NULL,active INTEGER NOT NULL) STRICT;`);
  for (const id of ['fixture-owner','another-owner'])
    db.prepare('INSERT INTO cart VALUES (?,0,1,1)').run(owner(id));

  async function spawn(job={}) {
    const child=fork(new URL('./receipt-worker.mjs',import.meta.url),[],{
      env:{},execArgv:[],timeout:15000,stdio:['ignore','inherit','inherit','ipc'],
    });
    workers.add(child);
    const messages=[];
    child.on('message',m=>messages.push(m));
    const exit=once(child,'exit').then(([code,signal])=>{
      workers.delete(child);
      return {code,signal};
    });
    async function expectStage(stage,send) {
      const next=once(child,'message').then(([m])=>m.stage);
      if (send) child.send(send);
      assert.equal(await Promise.race([next,exit]),stage);
    }
    await expectStage('ready',{dir,job});
    return {
      waitForReservation:()=>expectStage('reserved','go'),
      async run() {
        child.send('go');
        const result=await exit;
        assert.equal(result.signal,null);
        if (job.crash) {
          assert.equal(result.code,{before:71,during:72,beforeCommit:73,after:74}[job.crash]);
          return;
        }
        assert.equal(result.code,0);
        const done=messages.at(-1);
        assert.equal(done.stage,'done');
        assert.equal(typeof done.label,'string');
        assert.doesNotMatch(done.label,/fixture-|internal-only|weekly_add|another-owner/);
        return done;
      }
    };
  }
  function check(units,states) {
    const rows=db.prepare('SELECT * FROM receipts').all();
    assert.deepEqual(rows.map(x=>x.state).sort(),states.slice().sort());
    for (const row of rows) {
      for (const x of [row.event,row.signature,row.token??row.event]) assert.match(x,/^[a-f0-9]{64}$/);
    }
    assert.equal(db.prepare('SELECT units FROM cart WHERE owner=?').get(owner('fixture-owner')).units,units);
    assert.equal(db.prepare('SELECT units FROM cart WHERE owner=?').get(owner('another-owner')).units,0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }
  return {db,spawn,send:async job=>(await spawn(job)).run(),check};
}

test('four independent processes deliver the same add once',async t=>{
  const {spawn,check}=lab(t);
  const clients=await Promise.all(Array.from({length:4},()=>spawn()));
  const replies=await Promise.all(clients.map(c=>c.run()));
  assert.equal(replies.reduce((sum,r)=>sum+r.writes,0),1);
  assert.equal(replies.filter(r=>r.label.includes('已加入 1 件')).length,1);
  for (const r of replies.filter(r=>!r.writes)) assert.match(r.label,/已處理|勿重複操作/);
  check(1,['done']);
});

test('redelivery during pricing is held and a later replay is a duplicate',async t=>{
  const {spawn,send,check}=lab(t);
  const first=await spawn({pause:true});
  await first.waitForReservation();
  assert.match((await send()).label,/勿重複操作/);
  check(0,['pending']);
  assert.match((await first.run()).label,/已加入 1 件/);
  assert.match((await send()).label,/已處理/);
  check(1,['done']);
});

for (const crash of ['before','during','beforeCommit','after']) {
  test('abrupt process exit '+crash+' never replays a possibly accepted add',async t=>{
    const {send,check}=lab(t);
    await send({crash});
    const committed=crash==='after';
    const result=await send();
    assert.match(result.label,committed?/已處理/:/勿重複操作/);
    assert.equal(result.writes,0);
    check(committed?1:0,[committed?'done':'pending']);
  });
}

test('the same event ID with another owner or payload is a conflict',async t=>{
  const {send,check}=lab(t);
  assert.equal((await send()).writes,1);
  for (const job of [{owner:'another-owner'},{data:'jd=shop_cart'}]) {
    const response=await send(job);
    assert.match(response.label,/請重新確認操作/);
    assert.equal(response.writes,0);
  }
  check(1,['done']);
});

for (const [label,statement] of [
  ['revoked binding','UPDATE cart SET active=0'],
  ['changed cart generation','UPDATE cart SET version=version+1'],
  ['withdrawn reservation',"UPDATE receipts SET state='uncertain',token=NULL"]
]) test(label+' in a different connection during pricing blocks the write',async t=>{
  const {db,spawn,check}=lab(t);
  const request=await spawn({pause:true});
  await request.waitForReservation();
  db.exec(statement);
  const result=await request.run();
  assert.equal(result.writes,0);
  assert.match(result.label,/重新確認|勿重複操作/);
  check(0,[label==='withdrawn reservation'?'uncertain':'done']);
});

test('two distinct events based on one old cart do not overwrite each other',async t=>{
  const {spawn,check,send}=lab(t);
  const a=await spawn({event:'a',pause:true}),b=await spawn({event:'b',pause:true});
  await Promise.all([a.waitForReservation(),b.waitForReservation()]);
  assert.equal((await a.run()).writes,1);
  const stale=await b.run();
  assert.equal(stale.writes,0);
  assert.match(stale.label,/重新確認/);
  check(1,['done','done']);
  assert.equal((await send({event:'c'})).writes,1);
  check(2,['done','done','done']);
});

test('new deliberate adds survive restarts and stock stays enforced',async t=>{
  const {send,check}=lab(t);
  for (const event of ['a','b','c']) assert.equal((await send({event})).writes,1);
  assert.match((await send({event:'d'})).label,/可售數量不足/);
  assert.match((await send({event:'a'})).label,/已處理/);
  check(3,['done','done','done','done']);
});
