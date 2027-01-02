import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { shopifyWebhookHandler } from '@/lib/shopify/webhook-handler';
import { persistShopifyIntake } from '@/lib/shopify/intake';
import { shopifySnapshot, snapshotHash, type ShopifyOrderTopic } from '@/lib/shopify/intake-policy';
import { runReview } from '@/lib/orders/review-service';
import { reviewDraft } from '@/lib/orders/review-policy';
import { saveVendorBatch } from '@/lib/inventory/vendor-batch-store';
import { createPurchaseOrder, receivePurchaseOrder } from '@/lib/inventory/purchase-orders';
import { loadBatchReceipt } from '@/lib/inventory/vendor-batch-receipt';

const databaseUrl = process.env.CI === 'true' && process.env.NODE_ENV === 'test' ? process.env.DATABASE_URL : undefined;
function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [k,v] of Object.entries(fields)) for (const value of [v].flat()) data.append(k,value);
  return data;
}

test('CI only: signed Shopify paid preorder keeps net amount and HQ waits for counted receipt before mixed shipment', { skip: !databaseUrl }, async t => {
  const url = new URL(databaseUrl!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  assert.equal(process.env.DIRECT_URL, databaseUrl);
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('CI must not contact external systems'); });
  const db = new PrismaClient();
  try {
    const stamp = randomUUID();
    const asNumeric = (id: string) => BigInt(`0x${id.replace(/-/g,'')}`).toString();
    const orderId = asNumeric(stamp);
    const quoteVariant = asNumeric(randomUUID()), regularVariant = asNumeric(randomUUID());
    const shopDomain = `ci-lw-${stamp}.myshopify.com`, secret = 'ci-only-shopify-synthetic-key';
    const actor = await db.user.create({data:{email:stamp+'@lambwolf.test',name:'CI Shopify reviewer',passwordHash:'not-a-login',role:'admin'}});
    const vendor = await db.vendor.upsert({where:{id:'db080f07-9c1c-427c-b7ea-2eb4be2fa42f'},
      create:{id:'db080f07-9c1c-427c-b7ea-2eb4be2fa42f',vendorId:'CI-LW-VENDOR',name:'CI fixture vendor'},update:{}});
    const wh = await db.warehouse.upsert({where:{code:'WH-MAIN'},create:{code:'WH-MAIN',name:'CI main'},update:{}});
    const sku = 'FM-LW-Q10', regularSku = 'CI-FOOD-'+stamp;
    const lw = await db.product.create({data:{productId:'CI-SHOP-LW-'+stamp,sku:'CI-SHOP-LW-'+stamp,
      name:'CI bagel preorder',unit:'件',price:830,cost:539.5,category:'toys',vendorId:vendor.id,status:'active',defaultTemperature:'ambient',
      notes:'[HQ供貨] order\n[HQ進貨] 件 1 1 -',
      priceTiers:{create:{sku,variantKey:sku,shopifyVariantId:quoteVariant,shopifySku:sku,unit:'件',unitQty:1,price:830}}}});
    const regular = await db.product.create({data:{productId:regularSku,sku:regularSku,sourceSku:regularSku,name:'CI ordinary snack',
      category:'freeze_dried',unit:'g',price:100,status:'active',defaultTemperature:'ambient',
      priceTiers:{create:{sku:regularSku,shopifySku:regularSku,shopifyVariantId:regularVariant,weightGrams:30,unit:'g',unitQty:1,price:100,status:'active'}},
      inventoryBalances:{create:{warehouseId:wh.id,quantity:100,unit:'g',lastCountedAt:new Date()}}}});
    const now = new Date('2027-01-02T12:00:00Z');
    const raw = {id:orderId,name:'#CI-LW-WEB',currency:'TWD',created_at:now.toISOString(), updated_at:now.toISOString(),
      financial_status:'paid',subtotal_price:'849.00',total_discounts:'81.00',total_price:'909.00',
      total_shipping_price_set:{shop_money:{amount:'60.00',currency_code:'TWD'}},
      line_items:[{id:asNumeric(randomUUID()),variant_id:quoteVariant,sku,title:lw.name,quantity:1,price:'830.00',total_discount:'81.00',requires_shipping:true},
        {id:asNumeric(randomUUID()),variant_id:regularVariant,sku:regularSku,title:regular.name,quantity:1,price:'100.00',total_discount:'0.00',requires_shipping:true}],
      shipping_address:{name:'CI synthetic recipient',phone:'0900000000',address1:'CI isolated address'},
      shipping_lines:[{title:'宅配',code:'HOME'}],note_attributes:[]};
    const handler = (topic: ShopifyOrderTopic) => shopifyWebhookHandler(topic, {secret:()=>secret,domain:()=>shopDomain,
      persist:event=>persistShopifyIntake(db,event)});
    const eventId = randomUUID();
    const request = (topic: ShopifyOrderTopic, payload: typeof raw, id: string, override: Record<string,string> = {}) => {
      const body=JSON.stringify(payload);
      return new Request('https://ci.example.test/shopify',{method:'POST',body,headers:{
        'x-shopify-hmac-sha256':createHmac('sha256',secret).update(body).digest('base64'),
        'x-shopify-shop-domain':shopDomain,'x-shopify-topic':topic,'x-shopify-event-id':id,...override,
      }});
    };
    const where={externalStore_externalOrderId:{externalStore:shopDomain,externalOrderId:orderId}};
    assert.equal((await handler('orders/paid')(request('orders/paid',raw,eventId,{'x-shopify-hmac-sha256':'bad'}))).status,401);
    assert.equal((await handler('orders/paid')(request('orders/paid',raw,eventId,{'x-shopify-test':'true'}))).status,200);
    assert.equal(await db.order.findUnique({where}),null);
    // Same exact signed event may arrive concurrently. It must create only one HQ order.
    const responses = await Promise.all([handler('orders/paid')(request('orders/paid',raw,eventId)),handler('orders/paid')(request('orders/paid',raw,eventId))]);
    assert.deepEqual(responses.map(r=>r.status),[200,200]);
    const order = await db.order.findUniqueOrThrow({where,include:{items:true}});
    assert.equal(order.paymentStatus,'paid'); assert.equal(order.omsStatus,'NEW');
    assert.deepEqual([order.subtotal,order.discount,order.shippingFee,order.total],[849,81,60,909]);
    assert.equal(order.items.length,2);
    assert.ok(order.items.some(item=>item.productId===lw.id&&item.sku===sku&&item.unit==='件'&&item.quantity===1));
    assert.equal(await db.shopifyWebhookEvent.count({where:{shopDomain,topic:'orders/paid',eventId}}),1);
    const countShipments=()=>db.shipment.count({where:{orderId:order.id}});
    const balance=()=>db.inventoryBalance.findUnique({where:{productId_warehouseId:{productId:lw.id,warehouseId:wh.id}}});
    const review={orderId:order.id,actorId:actor.id,sourceHash:snapshotHash(shopifySnapshot(raw)),sourceOnly:true,
      draft:reviewDraft({lines:[],method:'home',temperature:'ambient',recipient:'CI synthetic recipient',phone:'0900000000',address:'CI isolated address'})};
    assert.equal(await countShipments(),0); assert.equal(await balance(),null);
    const checked=await runReview(db,{...review,action:'check'});
    assert.equal(checked.ok,true,JSON.stringify(checked));
    await assert.rejects(runReview(db,{...review,action:'approve'}),/尚未核實入庫|實收數量不足/);
    assert.equal(await countShipments(),0); assert.equal(await balance(),null);
    // Actual warehouse workflow, not an arbitrary inventory balance or synthetic receipt row.
    const batchFields={vendorId:vendor.id,productId:[lw.id]};
    let batch=await saveVendorBatch(db,actor.id,form({...batchFields,number:stamp,direct:'0',unit:['件'],quantity:['1'],version:[lw.updatedAt.toISOString()]}),'order');
    const po=await createPurchaseOrder(db,{vendorBatchId:batch.id,vendorId:vendor.id,warehouseId:wh.id,supplierDocumentNumber:batch.number,
      createdById:actor.id,remindFromDate:now,shippingCostCents:0,packagingCostCents:0,processingCostCents:0,taxAmountCents:0,discountAmountCents:0,
      note:null,attachments:[],items:[{productId:lw.id,quantityGrams:1,rawAmountCents:53950}]});
    batch=await saveVendorBatch(db,actor.id,form({...batchFields,batchId:batch.id,revision:batch.revision,document:stamp+'-D1',shipped:['1'],received:['1']}),'delivery');
    const purchase=await db.purchaseOrder.findUniqueOrThrow({where:{id:po.id},include:{items:true,receipt:{include:{items:true}},receipts:{include:{items:true}}}});
    const receiptPlan=await loadBatchReceipt(db,purchase,actor.id);
    assert.ok(receiptPlan?.version); assert.deepEqual(receiptPlan.lines.map(x=>[x.unit,x.quantityGrams]),[['件',1]]);
    const receiptSubmission={key:randomUUID(),lines:receiptPlan.lines,batchVersion:receiptPlan.version};
    assert.ok((await receivePurchaseOrder(db,po.id,actor.id,receiptSubmission))?.receipt.id);
    assert.equal((await receivePurchaseOrder(db,po.id,actor.id,receiptSubmission))?.alreadyReceived,true);
    assert.equal((await balance())?.quantity,1);
    assert.equal(await db.inventoryTransaction.count({where:{productId:lw.id,type:'purchase_in'}}),1);
    const rechecked=await runReview(db,{...review,action:'check'}); assert.equal(rechecked.ok,true,JSON.stringify(rechecked));
    const approved=await runReview(db,{...review,action:'approve'}); assert.equal(approved.ok,true,JSON.stringify(approved));
    const saved=await db.order.findUniqueOrThrow({where,include:{shipments:{include:{items:true}}}});
    assert.equal(saved.paymentStatus,'paid'); assert.equal(saved.total,909);
    assert.equal(saved.omsStatus,'FULFILLMENT_PENDING'); assert.equal(saved.shipments.length,1);
    const shipment=saved.shipments[0]; assert.equal(shipment.status,'pending');
    assert.deepEqual(shipment.items.map(i=>[i.productId,i.quantity]).sort(),[[lw.id,1],[regular.id,1]].sort());
    assert.equal((await balance())?.quantity,1);
    await db.shipment.update({where:{id:shipment.id},data:{status:'shipped',shippedAt:new Date()}});
    await db.shipment.update({where:{id:shipment.id},data:{status:'shipped'}});
    assert.equal((await balance())?.quantity,0);
    assert.equal((await db.inventoryBalance.findUniqueOrThrow({where:{productId_warehouseId:{productId:regular.id,warehouseId:wh.id}}})).quantity,70);
    assert.equal(await db.inventoryTransaction.count({where:{productId:lw.id,type:'sales_out'}}),1);
    assert.equal(await countShipments(),1);
  } finally { await db.$disconnect(); }
});
