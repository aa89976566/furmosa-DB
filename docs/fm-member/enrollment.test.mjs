import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';

function fixture(channel='line', linkedSubject=null, route='cart', complete=true) {
  const shop='mock',session='browser',subject=channel==='line'?'demo':null;
  const row={member:'m',customer:'41',generation:'1',subject:linkedSubject};
  const ledger=simulateBindings(shop,[row],{shop,complete,rows:[]});
  const flow=simulateEnrollment(shop,ledger);
  const intent={session,channel,subject,route,reference:'ref',issuedAt:10,expiresAt:50};
  const id=flow.begin(intent);
  const lookup={shop,kind:'mapped',complete:true,member:'m',customer:'41',generation:'1',linkedSubject};
  const shopify={shop,session,customer:'41',verified:true,expiresAt:45};
  const line={shop,session,subject,generation:'1',verified:true,expiresAt:45};
  const step=(patch={})=>flow.advance(id,{session,subject,lookup,now:12,...patch});
  const issue=()=>step({shopify,consent:true}).nonce;
  const event=nonce=>({type:'accountLink',result:'ok',shop,verified:true,subject,nonce});
  return {ledger,flow,id,intent,lookup,shopify,line,step,issue,event,row};
}
const returned=route=>({kind:'return',route,reference:'ref'});
for(const route of ['cart','refill','activity','member']){
  test('web login returns once to '+route+' without requiring LINE',()=>{
    const x=fixture('web',null,route);
    assert.deepEqual(x.step(),{kind:'shopify-login'});
    assert.deepEqual(x.step({shopify:x.shopify,route:'other',reference:'changed'}),returned(route));
    assert.equal(x.step({shopify:x.shopify}).kind,'deny');
    assert.deepEqual(x.ledger.audit(),[]);
  });
  test('verified LINE skips new signup for '+route,()=>{
    const x=fixture('line','demo',route);
    assert.deepEqual(x.step({line:x.line}),returned(route));
    assert.deepEqual(x.ledger.audit(),[]);
  });
}

test('interrupted link resumes with original deadline and one receipt',()=>{
  const x=fixture();
  assert.equal(x.step().kind,'shopify-login');
  assert.equal(x.step({shopify:x.shopify,marketing:true}).kind,'confirm-link');
  const nonce=x.issue();
  assert.equal(Buffer.from(nonce,'base64').length,24);
  assert.equal(x.flow.begin({...x.intent,issuedAt:13,expiresAt:99}),x.id);
  assert.equal(x.step({now:14,shopify:x.shopify}).nonce,nonce);
  assert.equal(x.step({now:15,lookup:null}).kind,'retry');
  const reply={now:16,shopify:x.shopify,line:x.event(nonce),marketing:false};
  assert.deepEqual(x.step(reply),returned('cart'));
  assert.equal(x.step(reply).kind,'deny');
  assert.equal(x.ledger.audit().length,1);
  assert.ok(x.ledger.matches({...x.row,shop:'mock',subject:'demo',generation:'2'}));
});
for(const [kind,want] of [['new','enrollment-required'],['guest','guest'],
  ['refill-only','verify-existing'],['conflict','review'],['unknown','review']]){
  test('separate '+kind+' case without writes',()=>{
    const x=fixture();
    const lookup={...x.lookup,kind,phone:'same',name:'same'};
    assert.deepEqual(x.step({lookup,consent:true}),{kind:want});
    assert.deepEqual(x.ledger.audit(),[]);
  });
}
for(const [name,patch] of [
  ['wrong user',{subject:'someone'}],['wrong shop',{shop:'other'}],
  ['forged callback',{verified:false}],['failed callback',{result:'failed'}],
  ['wrong nonce',{nonce:'other'}],['wrong event',{type:'message'}],
]){
  test(name+' invalidates callback',()=>{
    const x=fixture(),line=x.event(x.issue());
    assert.equal(x.step({shopify:x.shopify,line:{...line,...patch}}).kind,'restart');
    assert.equal(x.step({shopify:x.shopify,line}).kind,'deny');
    assert.deepEqual(x.ledger.audit(),[]);
  });
}
test('request from another session or LINE cannot consume the real continuation',()=>{
  const x=fixture(),line=x.event(x.issue());
  for(const patch of [{session:'other'},{subject:'other'}])
    assert.equal(x.step({shopify:x.shopify,line,...patch}).kind,'deny');
  assert.deepEqual(x.step({shopify:x.shopify,line}),returned('cart'));
});
test('a different account cannot replace existing LINE through enrollment',()=>{
  const x=fixture('line','someone');
  assert.equal(x.step({shopify:x.shopify,consent:true}).kind,'review');
  assert.deepEqual(x.ledger.audit(),[]);
});
test('relink to same LINE cannot restore an interrupted operation',()=>{
  const x=fixture();
  const line=x.event(x.issue());
  const proof={...x.row,shop:'mock',ownerVerified:true,action:'link',target:'demo',
    verifiedLine:'demo',issuedAt:11,expiresAt:40,nonce:'elsewhere'};
  assert.equal(x.ledger.apply(proof,13),'applied');
  assert.equal(x.ledger.apply({...proof,action:'revoke',subject:'demo',target:null,
    generation:'2',nonce:'revoke'},14),'applied');
  assert.equal(x.step({now:15,shopify:x.shopify,line,lookup:{...x.lookup,generation:'3'}}).kind,'restart');
  assert.equal(x.ledger.audit().length,2);
});
test('closed ledger denies previously verified LINE',()=>{
  const x=fixture('line','demo');
  x.ledger.close();
  assert.equal(x.step({line:x.line}).kind,'restart');
});
test('unknown history blocks linking even after both verifications',()=>{
  const x=fixture('line',null,'refill',false);
  assert.equal(x.step({shopify:x.shopify,line:x.event(x.issue())}).kind,'review');
  assert.deepEqual(x.ledger.audit(),[]);
});
test('cancellation and expiry remain terminal during lookup outage',()=>{
  for (const stop of [{cancel:true},{consent:false},{now:45},{now:50}]){
    const x=fixture(),line=x.event(x.issue());
    assert.equal(x.step({...stop,lookup:null}).kind,'restart');
    assert.equal(x.step({now:51,shopify:{...x.shopify,expiresAt:100},line}).kind,'deny');
    assert.deepEqual(x.ledger.audit(),[]);
  }
});
test('unverified or conflicted Shopify identity never receives a LINE nonce',()=>{
  for(const patch of [{verified:false},{session:'elsewhere'},{customer:'42'},{shop:'other'},{expiresAt:12}]){
    const x=fixture();
    assert.ok(['restart','shopify-login'].includes(x.step({consent:true,shopify:{...x.shopify,...patch}}).kind));
  }
});
test('arbitrary return URLs and write actions rejected',()=>{
  for(const route of ['https://example.invalid','payment','create-order','redeem']) assert.throws(()=>fixture('web',null,route));
});
test('two tabs keep separate destinations, a completed link invalidates the other proof',()=>{
  const x=fixture(), first=x.issue();
  const second=x.flow.begin({...x.intent,route:'activity',reference:'event-2'});
  const args={session:'browser',subject:'demo',lookup:x.lookup,now:13,shopify:x.shopify,consent:true};
  const nonce=x.flow.advance(second,args).nonce;
  assert.notEqual(nonce,first);
  assert.deepEqual(x.flow.advance(second,{...args,line:x.event(nonce)}),
    {kind:'return',route:'activity',reference:'event-2'});
  assert.equal(x.step({now:14,shopify:x.shopify,line:x.event(first)}).kind,'restart');
  assert.equal(x.ledger.audit().length,1);
});
test('simultaneous web returns preserve two independent cart references',()=>{
  const x=fixture('web');
  const second=x.flow.begin({...x.intent,reference:'cart-2'});
  assert.notEqual(second,x.id);
  assert.deepEqual(x.flow.advance(second,{session:'browser',subject:null,lookup:x.lookup,
    now:14,shopify:x.shopify}),{kind:'return',route:'cart',reference:'cart-2'});
  assert.deepEqual(x.step({now:15,shopify:x.shopify}),returned('cart'));
});
test('LINE current session must match the ledger version and not be expired',()=>{
  for(const patch of [{generation:'2'},{verified:false},{expiresAt:12},{session:'other'},{shop:'other'}]){
    const x=fixture('line','demo');
    assert.equal(x.step({line:{...x.line,...patch}}).kind,'restart');
  }
});
