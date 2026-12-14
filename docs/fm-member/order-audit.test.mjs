import {test} from 'node:test';
import assert from 'node:assert/strict';
import {auditOrders} from './order-audit.mjs';
function sample(){
  const shop='mock',id='9007199254740993';
  return {orders:[{shop,id,snapshotId:id}],batch:{shop,complete:true,current:true,errorFree:true,
    rows:[{shop,orderId:id,customer:'987654321098765432'}]}};
}
for(const [name,edit,field,n=1] of [
  ['source key alone',()=>{},'withCustomer'],
  ['explicit null',x=>x.batch.rows[0].customer=null,'noCustomer'],
  ['absent field',x=>delete x.batch.rows[0].customer,'unknown'],
  ['no result',x=>x.batch.rows=[],'notFound'],
  ['partial',x=>x.batch.complete=false,'unverified'],
  ['field error',x=>x.batch.errorFree=false,'unverified'],
  ['stale',x=>x.batch.current=false,'unverified'],
  ['another shop',x=>x.batch.rows[0].shop='other','unverified'],
  ['unexpected order',x=>x.batch.rows[0].orderId='1','unverified'],
  ['snapshot mismatch',x=>x.orders[0].snapshotId='2','invalid'],
  ['numeric customer',x=>x.batch.rows[0].customer=123,'unknown'],
  ['duplicate HQ',x=>x.orders.push({...x.orders[0]}),'duplicate',2],
  ['source replay',x=>x.batch.rows.push({...x.batch.rows[0]}),'withCustomer'],
  ['conflicting evidence',x=>x.batch.rows.push({...x.batch.rows[0],customer:'8'}),'conflict'],
  ['two orders same customer',x=>{x.orders.push({shop:'mock',id:'2',snapshotId:'2'});
    x.batch.rows.push({...x.batch.rows[0],orderId:'2'})},'withCustomer',2],
]){
  test(name,()=>{
    const x=sample();edit(x);const before=structuredClone(x);
    const out=auditOrders('mock',x.orders,x.batch);
    assert.equal(out[field],n);
    const {total,distinctCustomers,...groups}=out;
    assert.equal(total,x.orders.length);
    assert.equal(Object.values(groups).reduce((a,b)=>a+b,0),total);
    assert.equal(distinctCustomers,field==='withCustomer'?1:0);
    assert.ok(Object.values(out).every(Number.isSafeInteger));
    assert.deepEqual(x,before);
  });
}
