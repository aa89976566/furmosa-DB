import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings,resumeBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';
import {simulatePrivacy,privacyNotice} from './privacy.mjs';

const row={shop:'demo',member:'mock-member',customer:'71',subject:'mock-a',generation:'1'};
const web={...row,verified:true,channel:'web',session:'mock-web',issuedAt:1,expiresAt:50,emailVersion:'mock-v1'};
const line={...web,channel:'line',session:'mock-line'};
const history={shop:row.shop,complete:true,rows:[]};
const seed=()=>simulateBindings(row.shop,[row],history);
function fixture(ledger=seed()){
  const p=simulatePrivacy(ledger);
  const begin=(s,action,channel)=>p.begin(s,{action,channel},10);
  const finish=(s,t)=>p.confirm(s,t.id,true,11);
  const run=(s,action,channel)=>finish(s,begin(s,action,channel));
  return {p,ledger,begin,finish,run};
}
const off={email:false,line:false,deletion:'none'};

test('membership, checkout, a binding and marketing flags never opt in',()=>{
  const {p,begin}=fixture();
  assert.deepEqual(p.read({...line,consent:true,marketing:true},10),off);
  assert.match(privacyNotice.text,/不影響/);
  assert.equal(begin(web,'register','email'),null);
  assert.equal(begin(web,'subscribe','all'),null);
  assert.equal(begin(line,'subscribe','email'),null);
  assert.equal(begin(web,'subscribe','line'),null);
  assert.deepEqual(p.audit(),[]);
});
test('subscriptions are independent, revocable across channels and do not touch the binding',()=>{
  const {p,run,ledger}=fixture();
  assert.equal(run(web,'subscribe','email'),'applied');
  assert.deepEqual(p.read(line,12),{...off,email:true});
  assert.equal(run(line,'subscribe','line'),'applied');
  assert.equal(run(web,'withdraw','line'),'applied');
  assert.deepEqual(p.read(web,12),{...off,email:true});
  assert.equal(run(line,'withdraw','email'),'applied');
  assert.deepEqual(p.read(web,12),off);
  assert.deepEqual(ledger.audit(),[]);
  assert.ok(ledger.matches(row));
});
test('a late opt-in cannot undo withdrawal even when it arrived before the first opt-in',()=>{
  const {begin,run,finish,p}=fixture();
  const old=begin(web,'subscribe','email');
  assert.equal(run(line,'withdraw','email'),'applied');
  assert.equal(finish(web,old),'stale');
  assert.equal(finish(web,old),'duplicate');
  assert.deepEqual(p.read(web,12),off);
  assert.equal(p.audit().length,1);
});
test('a replayed confirmation cannot resubscribe after withdrawal',()=>{
  const {begin,run,finish,p}=fixture();
  const t=begin(line,'subscribe','line');
  assert.equal(finish(line,t),'applied');
  run(web,'withdraw','line');
  assert.equal(finish(line,t),'duplicate');
  assert.deepEqual(p.read(line,12),off);
});
test('email changes do not transfer permission or reuse the old confirmation',()=>{
  const {begin,run,finish,p}=fixture();
  run(web,'subscribe','email');
  const t=begin(web,'subscribe','email');
  const changed={...web,emailVersion:'mock-v2'};
  assert.equal(finish(changed,t),'stale');
  assert.equal(p.read(changed,12).email,false);
  assert.equal(begin({...web,emailVersion:null},'subscribe','email'),null);
});
test('relink blocks old access and requires new LINE opt-in, preserving email',()=>{
  const {begin,run,finish,p,ledger}=fixture();
  run(web,'subscribe','email');
  run(line,'subscribe','line');
  const t=begin(line,'delete-request');
  assert.equal(ledger.apply({...row,action:'link',target:'mock-b',verifiedLine:'mock-b',
    ownerVerified:true,nonce:'mock-link',issuedAt:1,expiresAt:40},11),'applied');
  assert.equal(p.read(line,12),null);
  assert.equal(finish(line,t),'deny');
  assert.deepEqual(p.read({...line,subject:'mock-b',generation:'2'},12),{...off,email:true});
});
test('deletion is one review request, never erasure, and pauses marketing',()=>{
  const {begin,finish,run,p,ledger}=fixture();
  run(web,'subscribe','email');
  run(line,'subscribe','line');
  const pending=begin(web,'subscribe','email');
  const t=begin(web,'delete-request'), other=begin(line,'delete-request');
  assert.match(t.text,/不會立即刪除/);
  assert.equal(finish(web,t),'pending-review');
  assert.equal(finish(web,t),'duplicate');
  assert.equal(finish(line,other),'pending-review');
  assert.equal(finish(web,pending),'stale');
  assert.equal(begin(line,'subscribe','line'),null);
  assert.equal(run(web,'withdraw','email'),'applied');
  assert.deepEqual(p.read(line,12),{...off,deletion:'pending-review'});
  assert.equal(p.audit().filter(e=>e.action==='delete-request').length,1);
  assert.ok(ledger.matches(row));
  assert.deepEqual(ledger.audit(),[]);
});
for(const [name,patch] of Object.entries({expired:{expiresAt:10},future:{issuedAt:11},guest:{verified:false},
  shop:{shop:'else'},customer:{customer:'72'},version:{generation:'2'},member:{member:'other'},
  subject:{subject:'other'},session:{session:''},unknown:{channel:'chat'}})){
  test('deny '+name+' before read and change',()=>{
    const {p,begin}=fixture(),s={...line,...patch};
    assert.equal(p.read(s,10),null);
    assert.equal(begin(s,'delete-request'),null);
    assert.equal(p.confirm(s,begin(line,'delete-request').id,true,10),'deny');
    assert.deepEqual(p.audit(),[]);
  });
}
test('another session cannot consume a valid intent',()=>{
  const {begin,finish,p}=fixture(),t=begin(web,'delete-request');
  assert.equal(finish({...web,session:'other'},t),'deny');
  assert.equal(finish(line,t),'deny');
  assert.equal(finish(web,t),'pending-review');
  assert.equal(p.audit().length,1);
});
test('cancel, malformed confirmation, clock rollback and renewal after expiry cannot apply',()=>{
  for(const [choice,now] of [[false,11],['true',11],[true,9],[true,50]]){
    const {p,begin}=fixture(),t=begin(web,'delete-request');
    const renewed={...web,expiresAt:100};
    assert.notEqual(p.confirm(renewed,t.id,choice,now),'pending-review');
    assert.equal(p.confirm(renewed,t.id,true,51),'duplicate');
    assert.deepEqual(p.audit(),[]);
  }
});
test('disclosure and audit reveal no identity or session fields and cannot be mutated',()=>{
  const {p,begin,finish}=fixture(),t=begin(line,'subscribe','line');
  assert.equal(t.notice,privacyNotice.version);
  t.channel='email';
  assert.equal(finish(line,t),'applied');
  assert.equal(p.read(web,12).line,true);
  const log=p.audit();
  assert.equal(log[0].notice,privacyNotice.version);
  assert.doesNotMatch(JSON.stringify([t,log]),/mock-|customer|subject|session/);
  log[0].action='other';
  assert.equal(p.audit()[0].action,'subscribe');
});
test('unlinked web account can withdraw and request review but cannot impersonate LINE',()=>{
  const ledger=simulateBindings(row.shop,[{...row,subject:null}],history);
  const {p,run}=fixture(ledger);
  assert.equal(p.read({...line,subject:null},11),null);
  assert.equal(run({...web,subject:null},'withdraw','line'),'applied');
  assert.equal(run({...web,subject:null},'delete-request'),'pending-review');
});
test('recovery requires a new verification and refuses prior action handles',()=>{
  const x=fixture(),t=x.begin(web,'subscribe','email');
  const {encoded,head}=x.ledger.close();
  assert.equal(x.finish(web,t),'deny');
  const ledger=resumeBindings(row.shop,encoded,head),next=fixture(ledger);
  assert.equal(next.p.read(web,12),null);
  const auth={...web,epoch:ledger.epoch};
  assert.equal(next.finish(auth,t),'deny');
  assert.deepEqual(next.p.read(auth,12),off);
});
test('a verified enrollment return is not a subscription or a deletion confirmation',()=>{
  const {p,ledger}=fixture(),flow=simulateEnrollment(row.shop,ledger);
  const id=flow.begin({...line,route:'member',reference:'cart-ref'});
  const login=flow.advance(id,{...line,now:9,line,consent:true,marketing:true,
    lookup:{...row,kind:'mapped',complete:true,linkedSubject:row.subject}});
  assert.equal(login.kind,'return');
  assert.equal(p.confirm(line,login.reference,true,10),'deny');
  assert.deepEqual(p.read(line,10),off);
});
test('a verified second member cannot read, consume or inherit another preference',()=>{
  const other={...row,member:'mock-other',subject:'mock-b',customer:'72'};
  const s={...line,...other};
  const {run,begin,finish,p}=fixture(simulateBindings(row.shop,[row,other],history));
  run(line,'subscribe','line');
  const t=begin(line,'delete-request');
  assert.equal(finish(s,t),'deny');
  assert.deepEqual(p.read(s,12),off);
  assert.equal(p.read(line,12).line,true);
  assert.equal(finish(line,t),'pending-review');
  assert.deepEqual(p.read(s,12),off);
});
test('each prompt carries the versioned notice and one distinct choice, with no preselection',()=>{
  const {begin}=fixture();
  const t=begin(web,'subscribe','email');
  assert.equal(t.disclosure,privacyNotice.text);
  assert.match(t.text,/Email/);
  assert.doesNotMatch(t.text,/LINE/);
  assert.equal(t.confirmed,undefined);
  assert.equal(begin(web,'delete-request','email'),null);
});
