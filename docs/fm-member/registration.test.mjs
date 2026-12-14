import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings,resumeBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';

const shop='demo',customer='42',member='hq-existing';
const ledgerOf=(rows=[],complete=true)=>simulateBindings(shop,rows,{shop,complete,rows:[]});
function fixture(kind='refill-only',channel='web',ledger=ledgerOf(),session='tab1',reserved='reserved',shopCustomer=customer){
  const customer=shopCustomer;
  const subject=channel==='line'?'mock-line':null;
  const flow=simulateEnrollment(shop,ledger);
  const intent={session,channel,subject,route:'refill',reference:'original',issuedAt:1,expiresAt:80};
  const id=flow.begin(intent);
  const lookup={epoch:ledger.epoch,shop,kind,complete:true,current:true,origin:kind==='new'?'reservation':'refill',member:kind==='new'?reserved:member,
    customer,revision:'v1',unique:true,linkedSubject:null};
  const shopify={epoch:ledger.epoch,shop,session,customer,verified:true,expiresAt:60};
  const registration={epoch:ledger.epoch,shop,session,flow:id,customer,kind,member:lookup.member,revision:'v1',
    consent:true,issuedAt:5,expiresAt:50};
  if(kind==='refill-only') registration.refill={...registration,verified:true,purpose:'refill-owner'};
  const step=(patch={})=>flow.advance(id,{session,subject,now:10,lookup,shopify,registration,...patch});
  const prompt=step({registration:null});
  return {ledger,lookup,registration,shopify,step,prompt};
}
const returned={kind:'return',route:'refill',reference:'original'};
for(const kind of ['new','refill-only']){
  test(kind+' returns once and preserves HQ identity without automatically linking LINE',()=>{
    const x=fixture(kind);
    assert.equal(x.prompt.kind,kind==='new'?'enrollment-required':'verify-existing');
    assert.equal(x.ledger.audit().length,0);
    assert.deepEqual(x.step(),returned);
    assert.equal(x.step().kind,'deny');
    assert.ok(x.ledger.matches({shop,member:x.lookup.member,customer,subject:null,generation:'1'}));
    assert.equal(x.ledger.audit().length,1);
  });
  test(kind+' requires distinct LINE consent and a verified callback',()=>{
    const x=fixture(kind,'line');
    assert.deepEqual(x.step({consent:true,marketing:true}),{kind:'confirm-link'});
    const lookup={...x.lookup,kind:'mapped',generation:'1'};
    const next=x.step({registration:null,lookup,consent:true});
    assert.equal(next.kind,'await-line');
    const line={type:'accountLink',shop,subject:'mock-line',nonce:next.nonce,verified:true,result:'ok'};
    assert.deepEqual(x.step({lookup,line,registration:null}),returned);
    assert.equal(x.ledger.audit().length,2);
  });
}
test('two tabs, same Shopify customer, different reserved HQ numbers',()=>{
  const a=fixture('new'),b=fixture('new','web',a.ledger,'tab2','other');
  assert.deepEqual(a.step(),returned);
  assert.equal(b.step().kind,'review');
  assert.equal(a.ledger.audit().length,1);
});
test('concurrent claims cannot attach one refill membership twice',()=>{
  const a=fixture(),b=fixture('refill-only','web',a.ledger,'tab2','ignored','43');
  assert.deepEqual(a.step(),returned);
  assert.equal(b.step().kind,'review');
  assert.equal(a.ledger.audit().length,1);
});
test('closed ledger denies a delayed request, restored ledger retains uniqueness',()=>{
  const x=fixture();
  assert.deepEqual(x.step(),returned);
  const delayed=fixture('new','web',x.ledger);
  const {encoded,head}=x.ledger.close();
  assert.equal(delayed.step().kind,'review');
  const restored=resumeBindings(shop,encoded,head);
  assert.equal(fixture('new','web',restored).step().kind,'review');
  assert.equal(restored.audit().length,1);
});
for(const [label,change] of Object.entries({
  missing:r=>delete r.refill, phone:r=>r.refill={phone:'same',name:'same',member,verified:true},
  purpose:r=>r.refill.purpose='shopify',expired:r=>r.refill.expiresAt=10,
  future:r=>r.refill.issuedAt=11,wrongMember:r=>r.refill.member='other',
  wrongSession:r=>r.refill.session='other',wrongShop:r=>r.refill.shop='other',
  wrongCustomer:r=>r.refill.customer='43',wrongFlow:r=>r.refill.flow='other',
  unverified:r=>r.refill.verified=false,oldVersion:r=>r.refill.revision='v0',
  consent:r=>r.consent=false,wrongKind:r=>r.kind='new',wrongIntent:r=>r.flow='other',
  noLogin:(_,x)=>x.shopify.verified=false,expiredLogin:(_,x)=>x.shopify.expiresAt=10,
  otherLogin:(_,x)=>x.shopify.customer='43',incomplete:(_,x)=>x.lookup.complete=false,
  changed:(_,x)=>x.lookup.revision='v2',ambiguous:(_,x)=>x.lookup.unique=false,
  linked:(_,x)=>x.lookup.linkedSubject='another',stale:(_,x)=>x.lookup.current=false,
  downgrade:(_,x)=>x.lookup.kind='new'
})){
  test('refuses '+label+' without a membership write',()=>{
    const x=fixture();
    change(x.registration,x);
    assert.ok(['review','retry','restart','deny'].includes(x.step().kind));
    assert.equal(x.ledger.audit().length,0);
  });
}
test('missing history never authorizes creating a new identity',()=>{
  const x=fixture('new','web',ledgerOf([],false));
  assert.equal(x.step().kind,'review');
  assert.equal(x.ledger.audit().length,0);
});
test('former LINE owner cannot claim a different new membership',()=>{
  const old={member:'prior',customer:'70',subject:null,generation:'2'};
  const ledger=simulateBindings(shop,[old],{shop,complete:true,rows:[{member:'prior',subject:'mock-line'}]});
  const x=fixture('new','line',ledger);
  assert.equal(x.step().kind,'review');
  assert.equal(ledger.audit().length,0);
  assert.ok(ledger.matches({...old,shop}));
});
test('cancel destroys the intent before any mapping',()=>{
  const x=fixture();
  assert.equal(x.step({cancel:true}).kind,'restart');
  assert.equal(x.step().kind,'deny');
  assert.equal(x.ledger.audit().length,0);
});
test('an incomplete lookup retries without extending the original grant',()=>{
  const x=fixture();
  assert.equal(x.step({lookup:{...x.lookup,complete:false}}).kind,'retry');
  assert.equal(x.step({now:50}).kind,'review');
  assert.equal(x.ledger.audit().length,0);
});
test('a recovered lookup can finish the original request once',()=>{
  const x=fixture();
  assert.equal(x.step({lookup:null}).kind,'retry');
  assert.deepEqual(x.step({now:15}),returned);
  assert.equal(x.step({now:16}).kind,'deny');
  assert.equal(x.ledger.audit().length,1);
});
test('a new account reservation cannot be substituted for an existing refill row',()=>{
  const x=fixture('new');
  x.lookup.origin='refill';
  assert.equal(x.step().kind,'review');
  assert.equal(x.ledger.audit().length,0);
});
test('an old account cannot be substituted with a fresh reservation',()=>{
  const x=fixture();
  x.lookup.origin='reservation';
  assert.equal(x.step().kind,'review');
  assert.equal(x.ledger.audit().length,0);
});
test('a valid LINE event cannot replace Shopify verification',()=>{
  const x=fixture('new','line');
  assert.equal(x.step({shopify:null,line:{verified:true,subject:'mock-line'}}).kind,'review');
  assert.equal(x.ledger.audit().length,0);
});
test('registration consent cannot double as marketing consent',()=>{
  const x=fixture('new');
  assert.deepEqual(x.step({marketing:true}),returned);
  assert.deepEqual(x.ledger.audit().map(e=>e.action),['register']);
});
for(const part of ['shopify','registration','refill','lookup']){
  test('recovery requires fresh '+part+' evidence before attaching refill history',()=>{
    const {encoded,head}=ledgerOf().close();
    const ledger=resumeBindings(shop,encoded,head);
    const x=fixture('refill-only','web',ledger);
    delete (part==='refill'?x.registration.refill:x[part]).epoch;
    assert.equal(x.step().kind,'review');
    assert.deepEqual(ledger.audit(),[]);
    const next=fixture('refill-only','web',ledger,'second');
    assert.deepEqual(next.step(),returned);
    assert.equal(ledger.audit().length,1);
  });
}
