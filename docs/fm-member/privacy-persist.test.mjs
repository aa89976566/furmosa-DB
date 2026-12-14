import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {simulateBindings,resumeBindings} from './binding-ledger.mjs';
import {
  createPrivacyStore,
  resumePrivacyStore,
  simulatePrivacy,
} from './privacy.mjs';

const row={shop:'demo',member:'mock-member',customer:'71',subject:'mock-a',generation:'1'};
const web={...row,verified:true,channel:'web',session:'mock-web',issuedAt:1,expiresAt:80,
  emailVersion:'mock-email-v1'};
const line={...web,channel:'line',session:'mock-line'};
const history={shop:row.shop,complete:true,rows:[]};

function fixture(store=createPrivacyStore(),ledger=simulateBindings(row.shop,[row],history)){
  const first=simulatePrivacy(ledger,store);
  const second=simulatePrivacy(ledger,store);
  const begin=(node,s,action,channel,now=10)=>node.begin(s,{action,channel},now);
  const confirm=(node,s,intent,now=11,choice=true)=>node.confirm(s,intent.id,choice,now);
  return {store,ledger,first,second,begin,confirm};
}

test('two nodes consume one confirmation once and see the same preference',()=>{
  const {first,second,begin,confirm}=fixture();
  const intent=begin(first,web,'subscribe','email');
  assert.equal(confirm(second,web,intent),'applied');
  assert.equal(confirm(first,web,intent),'duplicate');
  assert.equal(first.read(web,12).email,true);
  assert.equal(second.read(web,12).email,true);
  assert.equal(first.audit().length,1);
});

test('out-of-order opt-in cannot overtake a withdrawal from another node',()=>{
  const {first,second,begin,confirm}=fixture();
  const grant=begin(first,line,'subscribe','line');
  const withdraw=begin(second,web,'withdraw','line');
  assert.equal(confirm(second,web,withdraw),'applied');
  assert.equal(confirm(first,line,grant),'stale');
  assert.equal(first.read(line,12).line,false);
  assert.deepEqual(first.audit().map(x=>x.action),['withdraw']);
});

test('deletion review survives restart and pauses both channels',()=>{
  const x=fixture();
  for(const [s,channel] of [[web,'email'],[line,'line']]){
    const grant=x.begin(x.first,s,'subscribe',channel);
    assert.equal(x.confirm(x.second,s,grant),'applied');
  }
  const deletion=x.begin(x.first,web,'delete-request');
  assert.equal(x.confirm(x.second,web,deletion),'pending-review');
  const {encoded,head}=x.store.close();
  assert.doesNotMatch(encoded,/mock-member|mock-a|mock-email|customer|subject|session/);
  assert.equal(x.first.read(web,12),null);
  const ledgerState=x.ledger.close();
  const ledger=resumeBindings(row.shop,ledgerState.encoded,ledgerState.head);
  const store=resumePrivacyStore(encoded,head);
  const restored=simulatePrivacy(ledger,store);
  const authWeb={...web,epoch:ledger.epoch};
  const authLine={...line,epoch:ledger.epoch};
  assert.deepEqual(restored.read(authWeb,12),{email:false,line:false,deletion:'pending-review'});
  assert.deepEqual(restored.read(authLine,12),{email:false,line:false,deletion:'pending-review'});
  assert.equal(restored.begin(authWeb,{action:'subscribe',channel:'email'},12),null);
  assert.equal(restored.audit().filter(x=>x.action==='delete-request').length,1);
});

test('withdrawal survives restart and an older grant remains stale',()=>{
  const x=fixture();
  const grant=x.begin(x.first,web,'subscribe','email');
  assert.equal(x.confirm(x.second,web,grant),'applied');
  const older=x.begin(x.first,web,'subscribe','email');
  const withdraw=x.begin(x.second,line,'withdraw','email');
  assert.equal(x.confirm(x.first,line,withdraw),'applied');
  const checkpoint=x.store.close(),ledgerState=x.ledger.close();
  const ledger=resumeBindings(row.shop,ledgerState.encoded,ledgerState.head);
  const restored=simulatePrivacy(ledger,resumePrivacyStore(checkpoint.encoded,checkpoint.head));
  const auth={...web,epoch:ledger.epoch};
  assert.equal(restored.read(auth,12).email,false);
  assert.equal(restored.confirm(auth,older.id,true,12),'stale');
  assert.equal(restored.read(auth,13).email,false);
  assert.deepEqual(restored.audit().map(x=>x.action),['subscribe','withdraw']);
});

test('an unfinished intent remains usable only by a freshly verified restored session',()=>{
  const x=fixture(),intent=x.begin(x.first,web,'withdraw','email');
  const checkpoint=x.store.close();
  const ledgerState=x.ledger.close();
  const ledger=resumeBindings(row.shop,ledgerState.encoded,ledgerState.head);
  const restored=simulatePrivacy(ledger,resumePrivacyStore(checkpoint.encoded,checkpoint.head));
  assert.equal(x.first.confirm(web,intent.id,true,11),'deny');
  assert.equal(restored.confirm(web,intent.id,true,11),'deny');
  assert.equal(restored.confirm({...web,epoch:ledger.epoch},intent.id,true,11),'applied');
  assert.equal(restored.confirm({...web,epoch:ledger.epoch},intent.id,true,11),'duplicate');
});

test('a cancelled intent stays consumed after restart',()=>{
  const x=fixture(),intent=x.begin(x.first,web,'delete-request');
  assert.equal(x.first.confirm(web,intent.id,false,11),'cancelled');
  const checkpoint=x.store.close(),ledgerState=x.ledger.close();
  const ledger=resumeBindings(row.shop,ledgerState.encoded,ledgerState.head);
  const restored=simulatePrivacy(ledger,resumePrivacyStore(checkpoint.encoded,checkpoint.head));
  assert.equal(restored.confirm({...web,epoch:ledger.epoch},intent.id,true,12),'duplicate');
  assert.deepEqual(restored.audit(),[]);
});

test('two deletion requests collapse to one durable review event',()=>{
  const {first,second,begin,confirm}=fixture();
  const a=begin(first,web,'delete-request');
  const b=begin(second,line,'delete-request');
  assert.equal(confirm(second,line,b),'pending-review');
  assert.equal(confirm(first,web,a),'pending-review');
  assert.equal(first.audit().filter(x=>x.action==='delete-request').length,1);
  assert.equal(first.read(web,12).deletion,'pending-review');
});

test('a binding change during a store operation cannot expose or apply state',()=>{
  const store=createPrivacyStore(),ledger=simulateBindings(row.shop,[row],history);
  const node=simulatePrivacy(ledger,store);
  const intent=node.begin(web,{action:'subscribe',channel:'email'},10);
  assert.equal(ledger.apply({...row,action:'link',target:'mock-b',verifiedLine:'mock-b',
    ownerVerified:true,nonce:'privacy-race',issuedAt:1,expiresAt:70},11),'applied');
  assert.equal(node.confirm(web,intent.id,true,11),'deny');
  assert.equal(node.read(web,12),null);
  assert.deepEqual(node.read({...web,subject:'mock-b',generation:'2'},12),
    {email:false,line:false,deletion:'none'});
});

test('checkpoint rejects corruption, a stale head and duplicate owner rows',()=>{
  const x=fixture();
  const intent=x.begin(x.first,web,'withdraw','email');
  x.confirm(x.first,web,intent);
  const {encoded,head}=x.store.close();
  assert.throws(()=>resumePrivacyStore(encoded+' ',head),/untrusted checkpoint/);
  assert.throws(()=>resumePrivacyStore(encoded,'0'.repeat(64)),/untrusted checkpoint/);
  const data=JSON.parse(encoded);
  data.owners.push(structuredClone(data.owners[0]));
  const duplicate=JSON.stringify(data);
  const fake=createHash('sha256').update(duplicate).digest('hex');
  assert.throws(()=>resumePrivacyStore(duplicate,fake),/invalid checkpoint/);
});

test('a closed checkpoint source cannot accept new writes',()=>{
  const x=fixture();
  const first=x.store.close();
  const older=resumePrivacyStore(first.encoded,first.head);
  const active=simulatePrivacy(x.ledger,older);
  const intent=active.begin(web,{action:'withdraw',channel:'email'},10);
  const next=older.close();
  const current=resumePrivacyStore(next.encoded,next.head);
  assert.equal(active.confirm(web,intent.id,true,11),'deny');
  assert.equal(simulatePrivacy(x.ledger,current).confirm(web,intent.id,true,11),'applied');
});
