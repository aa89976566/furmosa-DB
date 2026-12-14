import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewOwner} from './order-owner.mjs';
function sample(){
  const identity={shop:'demo',member:'m',subject:'new',generation:'v2'};
  return {session:{...identity,verified:true},bindings:[{...identity,customer:'42',status:'active'}],
    order:{shop:'demo',id:'17',snapshotId:'17',member:'m',attributionVerified:true},
    evidence:{shop:'demo',orderId:'17',customer:'42',sourceVerified:true,current:true}};
}
const cases=[
 ['verified current owner',()=>{},'visible'],
 ['no identity proof',x=>x.session.verified=false],
 ['old account after relink',x=>x.session.subject='old'],
 ['same account earlier binding',x=>x.session.generation='v1'],
 ['revoked',x=>x.bindings[0].status='revoked'],
 ['two LINE owners',x=>x.bindings.push({...x.bindings[0],member:'n',customer:'43'})],
 ['customer reused',x=>x.bindings.push({...x.bindings[0],subject:'other',member:'n'})],
 ['member reused',x=>x.bindings.push({...x.bindings[0],subject:'other',customer:'43'})],
 ['wrong shop',x=>x.evidence.shop='elsewhere'],
 ['wrong order',x=>x.evidence.orderId='18'],
 ['snapshot mismatch',x=>x.order.snapshotId='18'],
 ['wrong member',x=>x.order.member='n'],
 ['customer mismatch',x=>x.evidence.customer='43'],
 ['missing source ID despite matching contacts',x=>{delete x.evidence.customer;x.evidence.phone=x.session.phone='same'}],
 ['guest requires independent proof',x=>x.evidence.customer=null,'guest-review'],
 ['unverified source',x=>x.evidence.sourceVerified=false],
 ['stale evidence',x=>x.evidence.current=false],
 ['missing link',x=>x.order.member=null,'candidate-only'],
 ['unverified attribution',x=>x.order.attributionVerified=false,'candidate-only'],
 ['numeric conversion forbidden',x=>x.evidence.customer=42],
];
for(const [name,edit,expected='deny'] of cases) test(name,()=>{
  const x=sample();edit(x);const before=structuredClone(x);
  assert.equal(reviewOwner(x),expected);assert.equal(reviewOwner(x),expected);assert.deepEqual(x,before);
});
