import assert from 'node:assert/strict';
import { it } from 'node:test';
import { cartReceiptCheckpointHead, createCartEventReceipts, resumeCartEventReceipts } from '../weekly-receipts';

const owner='private-owner';
const request='postback|jd=shop_add&variant=62&category=all';

it('reserves one event atomically across two nodes and completes it once',()=>{
  const receipts=createCartEventReceipts();
  const first=receipts.reserve(owner,'event-1',request);
  assert.equal(first.kind,'accepted');
  assert.equal(receipts.reserve(owner,'event-1',request).kind,'uncertain');
  assert.equal(first.kind==='accepted' && receipts.finish(first.token),true);
  assert.equal(receipts.reserve(owner,'event-1',request).kind,'duplicate');
  assert.deepEqual(receipts.summary(),{done:1,pending:0,uncertain:0});
});

it('same event ID with another payload or owner is a conflict',()=>{
  const receipts=createCartEventReceipts();
  const first=receipts.reserve(owner,'event-1',request);
  assert.equal(first.kind,'accepted');
  assert.equal(receipts.reserve(owner,'event-1',request+'x').kind,'conflict');
  assert.equal(receipts.reserve('other-owner','event-1',request).kind,'conflict');
});

it('completed receipt survives restart without storing raw owner, event or payload',()=>{
  const receipts=createCartEventReceipts();
  const first=receipts.reserve(owner,'event-secret',request);
  assert.equal(first.kind,'accepted');
  assert.equal(first.kind==='accepted' && receipts.finish(first.token),true);
  const saved=receipts.close();
  assert.doesNotMatch(saved.encoded,/private-owner|event-secret|shop_add|variant/);
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  assert.equal(restored.reserve(owner,'event-secret',request).kind,'duplicate');
  assert.equal(restored.reserve(owner,'event-secret',request+'x').kind,'conflict');
});

it('crash after durable reservation becomes uncertain and is never replayed',()=>{
  const receipts=createCartEventReceipts();
  assert.equal(receipts.reserve(owner,'event-crash',request).kind,'accepted');
  const saved=receipts.close();
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  assert.equal(restored.reserve(owner,'event-crash',request).kind,'uncertain');
  assert.deepEqual(restored.summary(),{done:0,pending:0,uncertain:1});
});

it('explicit uncertain outcome stays blocked through another restart',()=>{
  const receipts=createCartEventReceipts();
  const first=receipts.reserve(owner,'event-write-timeout',request);
  assert.equal(first.kind,'accepted');
  assert.equal(first.kind==='accepted' && receipts.markUncertain(first.token),true);
  const saved=receipts.close();
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  assert.equal(restored.reserve(owner,'event-write-timeout',request).kind,'uncertain');
});

for (const name of ['wrong pointer','corrupt checkpoint','duplicate receipt','invalid state'])
  it('rejects '+name,()=>{
    const receipts=createCartEventReceipts();
    const saved=receipts.close();
    if(name==='wrong pointer') assert.throws(()=>resumeCartEventReceipts(saved.encoded,'0'.repeat(64)));
    else if(name==='corrupt checkpoint') assert.throws(()=>resumeCartEventReceipts(saved.encoded+'x',saved.head));
    else {
      const row={receipt:'1'.repeat(64),signature:'2'.repeat(64),state:name==='invalid state'?'new':'done'};
      const encoded=JSON.stringify({version:1,rows:name==='duplicate receipt'?[row,row]:[row]});
      assert.throws(()=>resumeCartEventReceipts(encoded,cartReceiptCheckpointHead(encoded)));
    }
  });

it('only a live outstanding reservation is eligible at the write boundary',()=>{
  const receipts=createCartEventReceipts();
  const result=receipts.reserve(owner,'event-live',request);
  assert.equal(result.kind,'accepted');
  assert.equal(receipts.pending('unknown'),false);
  assert.equal(receipts.pending(result.token),true);
  assert.equal(receipts.finish(result.token),true);
  assert.equal(receipts.pending(result.token),false);
  assert.equal(receipts.finish(result.token),false);
});
it('uncertain and closed reservations are never writable after a checkpoint',()=>{
  const receipts=createCartEventReceipts();
  const a=receipts.reserve(owner,'event-a',request),b=receipts.reserve(owner,'event-b',request);
  assert.equal(a.kind,'accepted');assert.equal(b.kind,'accepted');
  assert.equal(receipts.markUncertain(a.token),true);
  assert.equal(receipts.pending(a.token),false);
  const saved=receipts.close();
  assert.equal(receipts.pending(b.token),false);
  const restored=resumeCartEventReceipts(saved.encoded,saved.head);
  assert.equal(restored.pending(b.token),false);
  assert.equal(restored.finish(b.token),false);
  assert.deepEqual(restored.summary(),{done:0,pending:0,uncertain:2});
});
