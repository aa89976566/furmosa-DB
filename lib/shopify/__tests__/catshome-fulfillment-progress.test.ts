import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observeCatshomeSourceProgress, invalidateCatshomeProgress } from '../catshome-fulfillment-progress';

const now='2027-01-01T00:00:00Z';
const gid=(r:string,n:string)=>'gid://shopify/'+r+'/'+n;
const group=(status='OPEN',remaining=3)=>({groupId:'5001',kind:'vendor_direct' as const,status,lines:[{sourceLineId:'2001',totalQuantity:3,remainingQuantity:remaining}]});
function fulfillment(displayStatus:string|null='FULFILLED', quantity=3) {
  return {id:gid('Fulfillment','9001'),status:'SUCCESS',displayStatus,updatedAt:now,deliveredAt:null as string|null,totalQuantity:quantity,requiresShipping:true,
    fulfillmentOrders:{pageInfo:{hasNextPage:false},nodes:[{id:gid('FulfillmentOrder','5001')}]},
    fulfillmentLineItems:{pageInfo:{hasNextPage:false},nodes:[{quantity,lineItem:{id:gid('LineItem','2001')}}]}};
}
const conn=(nodes:unknown[])=>({nodes,pageInfo:{hasNextPage:false}});
test('no source records and all units remaining: still pending',()=>{
  const r=observeCatshomeSourceProgress(group(),conn([]));
  assert.equal(r.state,'SOURCE_PENDING');assert.equal(r.safeToFulfill,false);assert.deepEqual(r.issues,[]);
});
test('closed SUCCESS + FULFILLED only means source recorded fulfillment, NOT actual dispatch',()=>{
  const r=observeCatshomeSourceProgress(group('CLOSED',0),conn([fulfillment()]));
  assert.equal(r.state,'SOURCE_FULFILLED_RECORDED');assert.equal(r.fulfilledQuantity,3);assert.equal(r.safeToFulfill,false);
});
test('partial quantity remains partial regardless of source carrier event',()=>{
  const r=observeCatshomeSourceProgress(group('IN_PROGRESS',2),conn([fulfillment('IN_TRANSIT',1)]));
  assert.equal(r.state,'SOURCE_PARTIAL');assert.equal(r.fulfilledQuantity,1);assert.deepEqual(r.issues,[]);
});
test('explicit transit and delivered source states; no real shipping authorization',()=>{
  const transit=observeCatshomeSourceProgress(group('CLOSED',0),conn([fulfillment('IN_TRANSIT')]));
  assert.equal(transit.state,'SOURCE_IN_TRANSIT_RECORDED');assert.equal(transit.safeToFulfill,false);
  const delivered=fulfillment('DELIVERED');delivered.deliveredAt=now;
  const r=observeCatshomeSourceProgress(group('CLOSED',0),conn([delivered]));
  assert.equal(r.state,'SOURCE_DELIVERED_RECORDED'); assert.equal(r.safeToFulfill,false);
  assert.equal(observeCatshomeSourceProgress(group('CLOSED',0),conn([fulfillment('DELIVERED')])).state,'SOURCE_REVIEW');
});
test('closed without fulfillment evidence and cancelled, held, incomplete groups fail closed',()=>{
  assert.equal(observeCatshomeSourceProgress(group('CLOSED',0),conn([])).state,'SOURCE_REVIEW');
  for(const status of ['CANCELLED','ON_HOLD','INCOMPLETE']) assert.equal(observeCatshomeSourceProgress(group(status),conn([])).state,'SOURCE_REVIEW');
});
test('line mismatch, inconsistent quantity, duplicate record and failed source status fail closed',()=>{
  const wrong=fulfillment();wrong.fulfillmentLineItems.nodes[0].lineItem.id=gid('LineItem','2002');
  assert.ok(observeCatshomeSourceProgress(group('CLOSED',0),conn([wrong])).issues.includes('PROGRESS_LINE_MISMATCH'));
  assert.ok(observeCatshomeSourceProgress(group('CLOSED',1),conn([fulfillment()])).issues.includes('PROGRESS_QUANTITY_MISMATCH'));
  const dup=fulfillment();
  assert.ok(observeCatshomeSourceProgress(group('CLOSED',0),conn([dup,dup])).issues.includes('PROGRESS_DUPLICATE'));
  for(const status of ['CANCELLED','ERROR','FAILURE']) {const f=fulfillment();f.status=status;assert.equal(observeCatshomeSourceProgress(group('CLOSED',0),conn([f])).state,'SOURCE_REVIEW');}
});
test('a fulfillment spanning local and vendor groups cannot be attributed to either',()=>{
  const cross=fulfillment();cross.fulfillmentOrders.nodes.push({id:gid('FulfillmentOrder','5002')});
  const r=observeCatshomeSourceProgress(group('CLOSED',0),conn([cross]));
  assert.equal(r.state,'SOURCE_REVIEW');assert.ok(r.issues.includes('PROGRESS_CROSS_GROUP'));assert.deepEqual(r.records,[]);
});
test('all fulfillment pagination must be complete; stale parent invalidates even good per-group evidence',()=>{
  const r=observeCatshomeSourceProgress(group('CLOSED',0),{...conn([fulfillment()]),pageInfo:{hasNextPage:true}});
  assert.equal(r.state,'SOURCE_REVIEW');
  const linePage=fulfillment();linePage.fulfillmentLineItems.pageInfo.hasNextPage=true;
  assert.equal(observeCatshomeSourceProgress(group('CLOSED',0),conn([linePage])).state,'SOURCE_REVIEW');
  const groupPage=fulfillment();groupPage.fulfillmentOrders.pageInfo.hasNextPage=true;
  assert.equal(observeCatshomeSourceProgress(group('CLOSED',0),conn([groupPage])).state,'SOURCE_REVIEW');
  const valid=observeCatshomeSourceProgress(group('CLOSED',0),conn([fulfillment()]));
  assert.equal(invalidateCatshomeProgress(valid).state,'SOURCE_REVIEW');assert.equal(invalidateCatshomeProgress(valid).safeToFulfill,false);
});
test('separate groups with the same order retain independent source progress',()=>{
  const direct=observeCatshomeSourceProgress(group(),conn([]));
  const otherFulfillment=fulfillment(); otherFulfillment.fulfillmentOrders.nodes[0].id=gid('FulfillmentOrder','5002');
  const other=observeCatshomeSourceProgress({...group('CLOSED',0),groupId:'5002',kind:'other'},conn([otherFulfillment]));
  assert.equal(direct.state,'SOURCE_PENDING');assert.equal(other.state,'SOURCE_FULFILLED_RECORDED');
  assert.equal(direct.fulfilledQuantity,0);assert.equal(other.fulfilledQuantity,3);
  assert.equal(direct.safeToFulfill,false);assert.equal(other.safeToFulfill,false);
});
