import { cancelUnreceivedPurchaseOrder } from '../cancel-purchase-order';
import { completeReceiptMetadata } from '../complete-receipt-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { postPurchaseReceipt } from '../post-purchase-receipt';
import { createPurchaseOrder, receivePurchaseOrder } from '../purchase-orders';

// Explicit loopback CI database only; never use DATABASE_URL as a fallback.
const candidate = process.env.INVENTORY_TEST_DATABASE_URL;
let isolated: string | undefined;
if (candidate) {
  try {
  const u = new URL(candidate);
  if (['localhost','127.0.0.1'].includes(u.hostname) && ['ci','inventory_test'].includes(u.pathname.slice(1))) isolated = candidate;
  } catch { /* Invalid test configuration never falls back to the runtime DB. */ }
}
test('PostgreSQL 分批收貨、重送、併發、舊單相容與原子回復', { skip: !isolated }, async () => {
  const db = new PrismaClient({datasources:{db:{url:isolated!}}});
  const stamp = randomUUID();
  const user = await db.user.create({data:{email:`${stamp}@inventory.test`,name:'CI',passwordHash:'not-a-login',role:'warehouse'}});
  const wh = await db.warehouse.create({data:{code:stamp,name:'CI isolated'}});
  const product = await db.product.create({data:{productId:stamp,sku:stamp,name:'CI product',price:1,unit:'g'}});
  const orders: string[] = [];
  async function order() {
    const o = await createPurchaseOrder(db,{vendorId:null,warehouseId:wh.id,supplierDocumentNumber:null,remindFromDate:new Date(),shippingCostCents:101,packagingCostCents:0,processingCostCents:0,taxAmountCents:0,discountAmountCents:0,note:null,createdById:user.id,items:[{productId:product.id,quantityGrams:1000,rawAmountCents:10001}],attachments:[]});
    orders.push(o.id);
    return {id:o.id,line:(await db.purchaseOrderItem.findFirstOrThrow({where:{purchaseOrderId:o.id}})).id};
  }
  const quantity = async () => (await db.inventoryBalance.findUnique({where:{productId_warehouseId:{productId:product.id,warehouseId:wh.id}}}))?.quantity ?? 0;
  try {
    const o = await order(); const key = randomUUID();
    const first = await receivePurchaseOrder(db,o.id,user.id,{key,lines:[{lineId:o.line,quantityGrams:400}]});
    assert.equal(await quantity(),400);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:o.id}})).status,'pending_receipt');
    assert.equal((await receivePurchaseOrder(db,o.id,user.id,{key,lines:[{lineId:o.line,quantityGrams:400}]})).receipt.id,first.receipt.id);
    await assert.rejects(receivePurchaseOrder(db,o.id,user.id,{key,lines:[{lineId:o.line,quantityGrams:401}]}),/內容不同/);
    await assert.rejects(receivePurchaseOrder(db,o.id,user.id,{key:randomUUID(),lines:[{lineId:o.line,quantityGrams:601}]}),/超過/);
    const concurrent = await Promise.allSettled([1,2].map(() => receivePurchaseOrder(db,o.id,user.id,{key:randomUUID(),lines:[{lineId:o.line,quantityGrams:600}]})));
    assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(await quantity(),1000);
    const receipts = await db.purchaseReceipt.findMany({where:{sourceOrderId:o.id}});
    assert.equal(receipts.length,2);
    assert.equal(receipts.reduce((sum,x)=>sum+Number(x.totalAmount.mul(100)),0),10102);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:o.id}})).status,'received');
    // Simulate an existing legacy receipt relationship without rewriting production data.
    const old = await order();
    await db.purchaseOrder.update({where:{id:old.id},data:{status:'received'}});
    await assert.rejects(receivePurchaseOrder(db,old.id,user.id,{key:randomUUID(),lines:[{lineId:old.line,quantityGrams:1000}]}),/結案/);
    const fail = await order();
    await db.inventoryBalance.update({where:{productId_warehouseId:{productId:product.id,warehouseId:wh.id}},data:{unit:'片'}});
    await assert.rejects(receivePurchaseOrder(db,fail.id,user.id,{key:randomUUID(),lines:[{lineId:fail.line,quantityGrams:400}]}),/單位/);
    assert.equal(await db.purchaseReceipt.count({where:{sourceOrderId:fail.id}}),0);
    assert.equal(await quantity(),1000);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:fail.id}})).status,'pending_receipt');
    assert.equal(await db.inventoryTransaction.count({where:{productId:product.id}}),2);
    await db.inventoryBalance.update({where:{productId_warehouseId:{productId:product.id,warehouseId:wh.id}},data:{unit:'g'}});
    const direct = { submissionKey: randomUUID(), vendorId:null, warehouseId:wh.id,
      supplierDocumentNumber:null, receiptDate:new Date('2026-10-26T04:00:00Z'),
      shippingCostCents:0, packagingCostCents:0, processingCostCents:0,
      taxAmountCents:0, discountAmountCents:0, note:null, createdById:user.id,
      items:[{productId:product.id,quantityGrams:100,rawAmountCents:100}],attachments:[] };
    const attempts = await Promise.all([postPurchaseReceipt(db,direct),postPurchaseReceipt(db,direct)]);
    assert.equal(attempts[0].id,attempts[1].id);
    assert.equal(await quantity(),1100);
    assert.equal((await postPurchaseReceipt(db,direct)).id,attempts[0].id);
    await assert.rejects(postPurchaseReceipt(db,{...direct,note:'changed'}),/內容不同/);
    assert.equal(await quantity(),1100);
    assert.equal(await db.inventoryTransaction.count({where:{productId:product.id}}),3);
    const unknown = await postPurchaseReceipt(db,{...direct,submissionKey:randomUUID(),receiptDate:null,supplierDocumentNumber:'audit-test'});
    assert.equal(unknown.receiptDate,null);
    const baselineQty = await quantity();
    const baselineCost = String((await db.product.findUniqueOrThrow({where:{id:product.id}})).averageCostPerGram);
    const vendor = await db.vendor.create({data:{vendorId:stamp,name:'CI vendor'}});
    const metadata = {receiptId:unknown.id,vendorId:vendor.id,date:'2026-10-25',actorId:user.id,actorName:user.name};
    const concurrentMetadata = await Promise.allSettled([completeReceiptMetadata(db,metadata),completeReceiptMetadata(db,metadata)]);
    assert.ok(concurrentMetadata.some(x=>x.status==='fulfilled'));
    await completeReceiptMetadata(db,metadata);
    assert.equal(await db.purchaseReceiptMetadataChange.count({where:{receiptId:unknown.id}}),1);
    assert.equal(await quantity(),baselineQty);
    assert.equal(String((await db.product.findUniqueOrThrow({where:{id:product.id}})).averageCostPerGram),baselineCost);
    const conflicting = await postPurchaseReceipt(db,{...direct,submissionKey:randomUUID(),receiptDate:null,supplierDocumentNumber:'audit-test'});
    await assert.rejects(completeReceiptMetadata(db,{...metadata,receiptId:conflicting.id}));
    const unchanged = await db.purchaseReceipt.findUniqueOrThrow({where:{id:conflicting.id}});
    assert.equal(unchanged.vendorId,null);
    assert.equal(unchanged.receiptDate,null);
    assert.equal(await db.purchaseReceiptMetadataChange.count({where:{receiptId:conflicting.id}}),0);


    const cancellable = await order();
    const beforeCancel = await quantity();
    const beforeCancelCost = String((await db.product.findUniqueOrThrow({where:{id:product.id}})).averageCostPerGram);
    await cancelUnreceivedPurchaseOrder(db,cancellable.id,'重複採購',user.id);
    await cancelUnreceivedPurchaseOrder(db,cancellable.id,'重送',user.id);
    const cancelled = await db.purchaseOrder.findUniqueOrThrow({where:{id:cancellable.id}});
    assert.equal(cancelled.status,'cancelled');
    assert.equal(cancelled.cancelReason,'重複採購');
    assert.equal(await db.statusAuditLog.count({where:{entityType:'purchase_order',entityId:cancellable.id}}),1);
    assert.equal(await quantity(),beforeCancel);
    assert.equal(String((await db.product.findUniqueOrThrow({where:{id:product.id}})).averageCostPerGram),beforeCancelCost);
    await assert.rejects(receivePurchaseOrder(db,cancellable.id,user.id,{key:randomUUID(),lines:[{lineId:cancellable.line,quantityGrams:100}]}));
    const partialCancel = await order();
    await receivePurchaseOrder(db,partialCancel.id,user.id,{key:randomUUID(),lines:[{lineId:partialCancel.line,quantityGrams:100}]});
    await assert.rejects(cancelUnreceivedPurchaseOrder(db,partialCancel.id,'不可作廢',user.id),/已有收貨/);
    await assert.rejects(cancelUnreceivedPurchaseOrder(db,partialCancel.id,'   ',user.id),/作廢原因/);
    const auditFailure = await order();
    const failingCancelDb = { $transaction: (run: (tx: unknown) => Promise<unknown>, options: unknown) => db.$transaction(tx => run(new Proxy(tx,{get(target,field) {
      if (field === 'statusAuditLog') return {create: async () => {throw new Error('CI cancellation audit failure');}};
      return Reflect.get(target,field);
    }})),options as never) } as unknown as PrismaClient;
    await assert.rejects(cancelUnreceivedPurchaseOrder(failingCancelDb,auditFailure.id,'驗證交易回復',user.id),/audit failure/);
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:auditFailure.id}})).status,'pending_receipt');
    const racing = await order();
    await Promise.allSettled([
      cancelUnreceivedPurchaseOrder(db,racing.id,'併發取消',user.id),
      receivePurchaseOrder(db,racing.id,user.id,{key:randomUUID(),lines:[{lineId:racing.line,quantityGrams:100}]})
    ]);
    const raceOrder = await db.purchaseOrder.findUniqueOrThrow({where:{id:racing.id},include:{receipts:true}});
    assert.ok(raceOrder.status !== 'cancelled' || raceOrder.receipts.length === 0,'作廢與收貨不得同時成功');
    const frog = await db.product.create({data:{
      productId:`${stamp}-frog`,sku:`${stamp}-frog`,name:'CI frog',price:1,unit:'隻',cost:70,
    }});
    await db.inventoryBalance.create({data:{
      productId:frog.id,warehouseId:wh.id,quantity:-5,unit:'隻',
    }});
    const mixed = await createPurchaseOrder(db,{
      vendorId:null,warehouseId:wh.id,supplierDocumentNumber:null,remindFromDate:new Date(),
      shippingCostCents:0,packagingCostCents:0,processingCostCents:0,taxAmountCents:0,
      discountAmountCents:0,note:null,createdById:user.id,attachments:[],
      items:[
        {productId:product.id,quantityGrams:100,rawAmountCents:18000},
        {productId:frog.id,quantityGrams:20,rawAmountCents:140000},
      ],
    });
    const [weighed, counted] = await db.purchaseOrderItem.findMany({
      where:{purchaseOrderId:mixed.id},orderBy:{lineNumber:'asc'},
    });
    assert.deepEqual([weighed.unit,counted.unit],['g','隻']);
    await db.product.update({where:{id:frog.id},data:{unit:'g'}});
    await assert.rejects(receivePurchaseOrder(db,mixed.id,user.id,{
      key:randomUUID(),lines:[{lineId:counted.id,quantityGrams:10}],
    }),/單位與採購單不一致/);
    await db.product.update({where:{id:frog.id},data:{unit:'隻'}});
    const mixedReceipt = await receivePurchaseOrder(db,mixed.id,user.id,{
      key:randomUUID(),lines:[{lineId:weighed.id,quantityGrams:100},{lineId:counted.id,quantityGrams:10}],
    });
    assert.equal(Number(mixedReceipt.receipt.totalAmount),880);
    await receivePurchaseOrder(db,mixed.id,user.id,{
      key:randomUUID(),lines:[{lineId:counted.id,quantityGrams:10}],
    });
    const countBalance = await db.inventoryBalance.findUniqueOrThrow({
      where:{productId_warehouseId:{productId:frog.id,warehouseId:wh.id}},
    });
    assert.deepEqual([countBalance.quantity,countBalance.unit],[15,'隻']);
    assert.equal((await db.product.findUniqueOrThrow({where:{id:frog.id}})).averageCostPerGram,null);
    const countLines = await db.purchaseReceiptItem.findMany({
      where:{productId:frog.id},include:{inventoryTransaction:true},
    });
    assert.equal(countLines.length,2);
    assert.ok(countLines.every(line=>line.inventoryTransaction.unit==='隻' && Number(line.newAverageCostPerGram)===70));
    assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:mixed.id}})).status,'received');
  } finally {
    // CI destroys the entire ephemeral PostgreSQL service after this job.
    // Keep immutable ledger records and their referenced fixtures intact until then.
    // Do not delete business rows or disable triggers to clean up a test.
    await db.$disconnect();
  }
});
