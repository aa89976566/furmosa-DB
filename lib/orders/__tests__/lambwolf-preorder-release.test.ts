import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { releaseLambwolfPreorderShipmentTx } from '../lambwolf-preorder-release';

function fixture(status = 'draft', paymentStatus = 'paid') {
  const events:string[]=[];
  const order = {
    id:'order',source:'line',externalStore:'line-chat',externalOrderId:'checkout',omsStatus:null,deletedAt:null,archivedAt:null,
    status,paymentStatus,paidAt:paymentStatus==='paid'?new Date():null,fulfillmentStatus:'pending',shippingMethod:'home',
    shippingAddress:'CI fixture address',cvsBrand:null,cvsStoreId:null,cvsStoreName:null,customerId:null,customer:null,
    note:'收件人：CI SYNTHETIC\n手機：0900000000',
    items:[{productId:'product',productName:'CI toy',sku:'FM-LW-Q45',quantity:1,weightGrams:null,variantKey:'FM-LW-Q45',unit:'件'}],
    shipments:[] as {status:string}[],
  };
  let ready=false;
  const tx = {
    $executeRaw:async()=>{events.push('legacy-lock')},
    $queryRaw:async(parts:TemplateStringsArray)=>{
      if(parts.join('?').includes('FOR UPDATE')){events.push('order-lock');return []}
      if(parts.join('?').includes('hq_lw_assert_order_stock')){events.push('receipt-check');if(!ready)throw Error('Lambwolf 尚未核實入庫');return [{ready:true}]}
      throw Error('unexpected query')
    },
    order:{findUnique:async()=>order,update:async(args:{data:{status:string}})=>{
      assert.deepEqual(args.data,{status:'confirmed'});
      events.push('confirm-card-draft');order.status=args.data.status;return order;
    }},
    shipment:{create:async()=>{events.push('shipment');order.shipments.push({status:'pending'});return {id:'shipment'}}},
    statusAuditLog:{create:async()=>{events.push('audit')}},
  } as unknown as Prisma.TransactionClient;
  return {order,events,ready:()=>{ready=true},release:()=>releaseLambwolfPreorderShipmentTx(tx,'order',{userId:'actor',name:'CI'},async()=>{events.push('number');return 'CI-SHP'})};
}

test('paid card draft waits for actual receipt, then confirms and releases exactly once', async()=>{
  const f=fixture();
  await assert.rejects(f.release(),/尚未核實入庫/);
  assert.deepEqual(f.events,['legacy-lock','order-lock','receipt-check']);
  assert.equal(f.order.status,'draft');
  assert.equal(f.order.shipments.length,0);
  const originalPaidAt=f.order.paidAt;
  f.events.length=0;f.ready();
  assert.deepEqual(await f.release(),{kind:'created',shipmentId:'shipment'});
  assert.deepEqual(f.events,['legacy-lock','order-lock','receipt-check','number','shipment','confirm-card-draft','audit']);
  assert.equal(f.order.paidAt,originalPaidAt);
  assert.equal(f.order.paymentStatus,'paid');
  assert.equal(f.order.status,'confirmed');
  f.events.length=0;
  assert.deepEqual(await f.release(),{kind:'already_released'});
  assert.deepEqual(f.events,['legacy-lock','order-lock']);
  assert.equal(f.order.shipments.length,1);
});

test('release rejects unpaid, cancelled or non-pending fulfillment before stock or shipment update',async()=>{
  for(const f of [fixture('draft','unpaid'),fixture('cancelled'),fixture('confirmed')]){
    if(f.order.status==='confirmed')f.order.fulfillmentStatus='shipped';
    f.ready();
    await assert.rejects(f.release(),/不是已核帳/);
    assert.deepEqual(f.events,['legacy-lock','order-lock']);
    assert.equal(f.order.shipments.length,0);
  }
});
