import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {simulateBindings,resumeBindings} from './binding-ledger.mjs';

const member={member:'m',customer:'42',generation:'1',subject:'a'};
const other={member:'n',customer:'43',generation:'1',subject:'b'};
const proof={...member,shop:'demo',nonce:'one',ownerVerified:true,action:'link',
  target:'c',verifiedLine:'c',issuedAt:10,expiresAt:20};
const session={member:'m',shop:'demo',verified:true,subject:'a',generation:'1'};
const order={shop:'demo',id:'9',snapshotId:'9',member:'m',attributionVerified:true};
const evidence={shop:'demo',orderId:'9',customer:'42',sourceVerified:true,current:true};
const verifiedHistory=(rows=[])=>({shop:'demo',complete:true,rows});
const setup=()=>simulateBindings('demo',[member,other],verifiedHistory());
const can=(l,s=session)=>l.checkOrder(s,order,evidence);
const unlink={...proof,action:'revoke',target:null,verifiedLine:null};

test('relink revokes former subject and preserves attribution for fresh login',()=>{
  const l=setup();
  assert.equal(can(l),'visible');
  assert.equal(l.apply(proof,10),'applied');
  assert.equal(can(l),'deny');
  assert.equal(can(l,{...session,generation:'2'}),'deny');
  assert.equal(can(l,{...session,subject:'c'}),'deny');
  assert.equal(can(l,{...session,subject:'c',generation:'2'}),'visible');
});
test('same subject after revoke and restore never revives old session or pending proof',()=>{
  const l=setup();
  assert.equal(l.apply(unlink,11),'applied');
  assert.equal(can(l),'deny');
  assert.equal(l.apply({...proof,nonce:'two',subject:null,generation:'2',target:'a',verifiedLine:'a',issuedAt:12},12),'applied');
  assert.equal(can(l),'deny');
  assert.equal(can(l,{...session,generation:'3'}),'visible');
  assert.equal(l.apply({...proof,nonce:'three'},13),'stale');
  assert.equal(l.apply(unlink,14),'duplicate');
  assert.equal(can(l,{...session,generation:'3'}),'visible');
  const log=l.audit();
  assert.deepEqual(log.map(x=>[x.before,x.after]),[['1','2'],['2','3']]);
  log.pop();
  assert.equal(l.audit().length,2);
});
test('concurrent proofs, duplicate delivery and changed payload',()=>{
  const l=setup();
  assert.equal(l.apply(proof,11),'applied');
  assert.equal(l.apply(proof,12),'duplicate');
  assert.equal(l.apply(unlink,12),'conflict');
  assert.equal(l.apply({...unlink,nonce:'new'},13),'stale');
  assert.equal(l.audit().length,1);
});
for (const [label,patch,expected='deny'] of [
  ['contact fields alone',{ownerVerified:false,phone:'demo',name:'demo'}],
  ['missing proof',{ownerVerified:undefined}],['wrong Shopify customer',{customer:'43'}],
  ['wrong shop',{shop:'other'}],['wrong LINE target',{verifiedLine:'d'}],
  ['target in use',{target:'b',verifiedLine:'b'},'conflict'],
  ['missing nonce',{nonce:''}],['expiry exclusive',{expiresAt:15}],
  ['future proof',{issuedAt:16}],['stale owner',{subject:'c'},'stale'],
  ['same user login',{target:'a',verifiedLine:'a'},'unchanged'],
  ['unverified revoke',{...unlink,ownerVerified:false}],
  ['missing member',{member:'unknown'}],['invalid action',{action:'merge'}],
]) test(label,()=>{
  const l=setup();
  assert.equal(l.apply({...proof,...patch},15),expected);
  assert.equal(can(l),'visible');
  assert.deepEqual(l.audit(),[]);
});
for (const field of ['member','customer','subject']) test('duplicate '+field+' blocks import',()=>{
  assert.throws(()=>simulateBindings('demo',[member,{...other,[field]:member[field]}]),/ambiguous/);
});
test('two unlinked members do not share access',()=>{
  const l=simulateBindings('demo',[member,other].map(r=>({...r,subject:null})),verifiedHistory());
  assert.equal(can(l),'deny');
  assert.equal(l.apply({...proof,subject:null},11),'applied');
  assert.equal(l.checkOrder({...session,subject:'c',generation:'2'}, {...order,member:null},evidence),'candidate-only');
});
test('a refused attempt cannot claim the target after another owner unlinks it',()=>{
  const l=setup(), attempt={...proof,target:'b',verifiedLine:'b'};
  assert.equal(l.apply(attempt,11),'conflict');
  assert.equal(l.apply({...unlink,...other,nonce:'release'},12),'applied');
  assert.equal(l.apply(attempt,13),'conflict');
  assert.equal(can(l),'visible');
});

test('fresh proof cannot transfer a previously released subject',()=>{
  const l=setup();
  assert.equal(l.apply({...unlink,...other,nonce:'release'},11),'applied');
  assert.equal(l.apply({...proof,nonce:'fresh',target:'b',verifiedLine:'b'},12),'review');
  assert.equal(can(l),'visible');
  assert.equal(l.audit().length,1);
});
test('replaced subject stays reserved for the same member',()=>{
  const l=setup();
  assert.equal(l.apply(proof,11),'applied');
  assert.equal(l.apply({...proof,...other,nonce:'new',target:'a',verifiedLine:'a'},12),'review');
  assert.equal(l.apply({...proof,subject:'c',target:'a',verifiedLine:'a',generation:'2',nonce:'restore'},13),'applied');
  assert.equal(can(l),'deny');
  assert.equal(can(l,{...session,generation:'3'}),'visible');
});
test('bootstrap reserves known former owners, blocks ambiguous imports',()=>{
  const past={subject:'earlier',member:'n'};
  const l=simulateBindings('demo',[member,other],verifiedHistory([past]));
  assert.equal(l.apply({...proof,target:'earlier',verifiedLine:'earlier'},11),'review');
  assert.throws(()=>simulateBindings('demo',[member,other],verifiedHistory([past,{...past,member:'m'}])),/ambiguous/);
  assert.throws(()=>simulateBindings('demo',[member,other],verifiedHistory([{subject:'a',member:'n'}])),/ambiguous/);
  assert.throws(()=>simulateBindings('demo',[member,other],verifiedHistory([{subject:'d',member:'absent'}])),/ambiguous/);
});
test('revocation survives restart, same subject requires a new generation',()=>{
  const l=setup();
  assert.equal(l.apply(unlink,11),'applied');
  const {encoded,head}=l.close();
  assert.equal(can(l),'deny');
  assert.equal(l.apply(proof,12),'deny');
  assert.throws(()=>l.close(),/closed/);
  const resumed=resumeBindings('demo',encoded,head);
  assert.equal(can(resumed),'deny');
  assert.equal(resumed.apply(unlink,12),'duplicate');
  assert.equal(resumed.apply({...proof,epoch:resumed.epoch,nonce:'bind-again',subject:null,generation:'2',
    target:'a',verifiedLine:'a'},13),'applied');
  assert.equal(can(resumed),'deny');
  assert.equal(can(resumed,{...session,epoch:resumed.epoch,generation:'3'}),'visible');
  assert.equal(resumed.audit().length,2);
});
test('rejects wrong shop, missing pointer, corruption and rollback to old checkpoint',()=>{
  const old=setup().close();
  const l=resumeBindings('demo',old.encoded,old.head);
  assert.equal(l.apply(proof,11),'deny');
  assert.equal(l.apply({...proof,epoch:l.epoch,nonce:'new-proof'},11),'applied');
  const current=l.close();
  assert.throws(()=>resumeBindings('other',current.encoded,current.head),/invalid/);
  assert.throws(()=>resumeBindings('demo',current.encoded),/untrusted/);
  assert.throws(()=>resumeBindings('demo',current.encoded+' ',current.head),/untrusted/);
  assert.throws(()=>resumeBindings('demo',old.encoded,current.head),/untrusted/);
});
test('rejected attempts are not silently reusable after a fresh process starts',()=>{
  const l=setup();
  const attempt={...proof,nonce:'refused-replay',target:'b',verifiedLine:'b'};
  const release={...unlink,...other,nonce:'release-once'};
  assert.equal(l.apply(attempt,11),'conflict');
  assert.equal(l.apply(release,12),'applied');
  const {encoded,head}=l.close();
  assert.doesNotMatch(encoded,/refused-replay|release-once|ownerVerified/);
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import {readFileSync} from 'node:fs';
    import {resumeBindings} from './binding-ledger.mjs';
    const {encoded,head,attempt,release}=JSON.parse(readFileSync(0,'utf8'));
    const l=resumeBindings('demo',encoded,head);
    const results=[l.apply(attempt,13),l.apply(release,13),
      l.apply({...attempt,epoch:l.epoch,nonce:'fresh'},14),l.audit().length];
    process.stdout.write(JSON.stringify(results));
  `],{cwd:new URL('.',import.meta.url),encoding:'utf8',
    input:JSON.stringify({encoded,head,attempt,release})});
  assert.equal(child.status,0,child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),['conflict','duplicate','review',1]);
});
test('history and refused receipts remain effective across two restart cycles',()=>{
  const l=setup();
  assert.equal(l.apply(proof,10),'applied');
  const freed={...unlink,subject:'c',generation:'2',nonce:'unlink-new'};
  assert.equal(l.apply(freed,11),'applied');
  const first=l.close();
  const restored=resumeBindings('demo',first.encoded,first.head);
  const claim={...proof,...other,epoch:restored.epoch,nonce:'claim'};
  assert.equal(restored.apply(claim,12),'review');
  const second=restored.close();
  assert.notEqual(first.head,second.head);
  const again=resumeBindings('demo',second.encoded,second.head);
  assert.equal(again.apply(claim,13),'conflict');
  assert.equal(again.apply({...claim,epoch:again.epoch,nonce:'different'},14),'review');
  assert.equal(again.apply({...proof,epoch:again.epoch,generation:'3',subject:null,nonce:'own'},15),'applied');
  assert.equal(can(again,{...session,epoch:again.epoch,subject:'c',generation:'4'}),'visible');
  assert.equal(again.audit().length,3);
});
test('absent history does not authorize an unknown target or disable revocation',()=>{
  const l=simulateBindings('demo',[member,other]);
  assert.equal(l.apply(proof,11),'review');
  assert.equal(can(l),'visible');
  assert.equal(l.apply({...unlink,nonce:'remove'},12),'applied');
  assert.equal(can(l),'deny');
  const copy=l.close();
  const r=resumeBindings('demo',copy.encoded,copy.head);
  assert.equal(r.apply({...proof,epoch:r.epoch,nonce:'retry',subject:null,generation:'2'},13),'review');
  assert.equal(r.apply({...proof,epoch:r.epoch,nonce:'restore',subject:null,generation:'2',
    target:'a',verifiedLine:'a'},14),'review');
  assert.equal(r.audit().length,1);
});
test('a different shop, incomplete page or missing rows cannot attest history',()=>{
  for (const source of [{...verifiedHistory(),shop:'elsewhere'},
    {...verifiedHistory(),complete:false},{complete:true,shop:'demo'}]){
    const l=simulateBindings('demo',[member,other],source);
    assert.equal(l.apply(proof,12),'review');
    assert.equal(can(l),'visible');
  }
});
