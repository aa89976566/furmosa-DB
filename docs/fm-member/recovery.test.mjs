import test from 'node:test';
import assert from 'node:assert/strict';
import {simulateBindings,resumeBindings} from './binding-ledger.mjs';
import {simulateEnrollment} from './enrollment.mjs';

const shop='mock',session='browser';
const row={shop,member:'m',subject:'a',customer:'41',generation:'1'};
const old={...row,verified:true,session,expiresAt:60};
const order={shop,id:'12',snapshotId:'12',member:'m',attributionVerified:true};
const source={shop,orderId:'12',customer:'41',sourceVerified:true,current:true};
const proof={...row,ownerVerified:true,action:'link',target:'b',verifiedLine:'b',
  issuedAt:1,expiresAt:60,nonce:'unused'};
const setup=(complete=true)=>simulateBindings(shop,[row],{shop,complete,rows:[]});
const restore=({encoded,head},history)=>resumeBindings(shop,encoded,head,history);
const read=(l,s)=>l.checkOrder(s,order,source);
const fresh=(l,s)=>({...s,epoch:l.epoch});

test('unchanged binding does not revive the old session',()=>{
  const live=setup();
  assert.equal(read(live,old),'visible');
  const l=restore(live.close());
  assert.equal(read(l,old),'deny');
  assert.equal(l.matches(old),false);
  assert.equal(read(l,fresh(l,old)),'visible');
  assert.equal(l.matches(fresh(l,old)),true);
  assert.deepEqual(l.audit(),[]);
});
for (const action of ['link','revoke']){
  test('unspent '+action+' proof cannot cross a restart',()=>{
    const l=restore(setup().close());
    const p=action==='link'?proof:{...proof,action,target:null,verifiedLine:null};
    assert.equal(l.apply(p,10),'deny');
    assert.equal(l.audit().length,0);
    assert.equal(l.apply(fresh(l,{...p,nonce:'new',issuedAt:11}),12),'applied');
    assert.equal(read(l,fresh(l,old)),'deny');
  });
}
test('an independent recovery of the same snapshot cannot reuse another session',()=>{
  const snapshot=setup().close(),a=restore(snapshot),b=restore(snapshot);
  const current=fresh(a,old);
  assert.equal(read(a,current),'visible');
  assert.equal(read(b,current),'deny');
  assert.equal(read(a,JSON.parse(JSON.stringify(current))),'deny');
  const next=a.close();
  assert.equal(next.encoded,snapshot.encoded);
  assert.equal(read(restore(next),current),'deny');
});
for(const channel of ['web','line']){
  test(channel+' lookup alone cannot upgrade a stale login',()=>{
    const l=restore(setup().close()),flow=simulateEnrollment(shop,l);
    const subject=channel==='web'?null:'a';
    const intent={channel,session,subject,route:'member',reference:'ref',issuedAt:2,expiresAt:55};
    const lookup=fresh(l,{...row,linkedSubject:'a',kind:'mapped',complete:true});
    const step=login=>flow.advance(flow.begin(intent),{session,subject,lookup,now:10,
      [channel==='web'?'shopify':'line']:login});
    assert.equal(step(old).kind,'restart');
    assert.deepEqual(step(fresh(l,old)),{kind:'return',route:'member',reference:'ref'});
  });
}
test('incomplete history remains blocked until same-head recovery and new proof',()=>{
  const snap=setup(false).close();
  const partial=restore(snap);
  assert.equal(partial.apply(fresh(partial,proof),10),'review');
  const next=partial.close();
  const recovered=restore(next,{shop,head:next.head,complete:true,rows:[{member:'m',subject:'a'}]});
  assert.equal(recovered.apply(fresh(recovered,proof),11),'conflict');
  assert.equal(recovered.apply({...proof,nonce:'new'},12),'deny');
  assert.equal(recovered.apply(fresh(recovered,{...proof,issuedAt:13,nonce:'fresh'}),14),'applied');
  assert.equal(recovered.audit().length,1);
});
for(const [name,patch] of Object.entries({shop:{shop:'else'},pointer:{head:'other'},
  partial:{complete:false},missing:{rows:[]},ambiguous:{rows:[{member:'other',subject:'a'}]}})){
  test('reject invalid history repair — '+name,()=>{
    const snap=setup(false).close();
    assert.throws(()=>restore(snap,{shop,head:snap.head,complete:true,rows:[{member:'m',subject:'a'}],...patch}));
  });
}
for (const stale of [true,false]){
  test('accountLink callback after restore with '+(stale?'old':'fresh')+' verification',()=>{
    const l=restore(simulateBindings(shop,[{...row,subject:null}],{shop,complete:true,rows:[]}).close());
    const flow=simulateEnrollment(shop,l);
    const id=flow.begin({channel:'line',session,subject:'a',route:'cart',reference:'cart1',issuedAt:2,expiresAt:40});
    const lookup=fresh(l,{...row,linkedSubject:null,kind:'mapped',complete:true});
    const step=line=>flow.advance(id,{session,subject:'a',now:10,lookup,shopify:fresh(l,old),consent:true,line});
    const {nonce}=step();
    assert.ok(nonce);
    const callback={shop,subject:'a',type:'accountLink',result:'ok',verified:true,nonce};
    assert.equal(step(stale?callback:fresh(l,callback)).kind,stale?'restart':'return');
    assert.equal(l.audit().length,stale?0:1);
  });
}
test('recovered prior owner still blocks another member after the next restart',()=>{
  const snap=simulateBindings(shop,[row,{member:'n',customer:'42',subject:null,generation:'1'}]).close();
  const repaired=restore(snap,{shop,head:snap.head,complete:true,
    rows:[{member:'m',subject:'a'},{member:'n',subject:'b'}]});
  const next=restore(repaired.close());
  assert.equal(next.apply(fresh(next,proof),10),'review');
  assert.equal(next.audit().length,0);
  assert.equal(read(next,fresh(next,old)),'visible');
});
