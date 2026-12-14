import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings} from './binding-ledger.mjs';

const member={member:'m',customer:'42',generation:'1',subject:'a'};
const other={member:'n',customer:'43',generation:'1',subject:'b'};
const proof={...member,shop:'demo',nonce:'one',ownerVerified:true,action:'link',
  target:'c',verifiedLine:'c',issuedAt:10,expiresAt:20};
const session={member:'m',shop:'demo',verified:true,subject:'a',generation:'1'};
const order={shop:'demo',id:'9',snapshotId:'9',member:'m',attributionVerified:true};
const evidence={shop:'demo',orderId:'9',customer:'42',sourceVerified:true,current:true};
const setup=()=>simulateBindings('demo',[member,other]);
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
  const l=simulateBindings('demo',[member,other].map(r=>({...r,subject:null})));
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
