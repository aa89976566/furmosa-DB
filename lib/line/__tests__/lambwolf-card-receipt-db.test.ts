import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { createPurchaseOrder, receivePurchaseOrder } from '@/lib/inventory/purchase-orders';
import { loadBatchReceipt } from '@/lib/inventory/vendor-batch-receipt';
import { saveVendorBatch } from '@/lib/inventory/vendor-batch-store';
import { releaseLambwolfPreorderShipmentTx } from '@/lib/orders/lambwolf-preorder-release';

const databaseUrl = process.env.CI === 'true' && process.env.NODE_ENV === 'test' ? process.env.DATABASE_URL : undefined;
function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [k,v] of Object.entries(fields)) for (const value of [v].flat()) data.append(k,value);
  return data;
}

test('CI only: signed LINE card payment, no receipt hold, supplier counted receipt and HQ whole shipment', {
  skip: !databaseUrl,
}, async t => {
  const url = new URL(databaseUrl!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1','localhost','[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');
  assert.equal(url.hash, '');
  assert.equal(process.env.DIRECT_URL, databaseUrl);

  const stamp = randomUUID();
  const appUrl = 'https://lambwolf-ci.example.test';
  const merchantId = 'synthetic-merchant', hashKey = 'synthetic-ci-key', hashIV = 'synthetic-ci-iv';
  const lineUserId = 'U' + '2'.repeat(32);
  const settings = {
    APP_ENV:'production', EXTERNAL_EFFECTS_MODE:'enabled', FINANCIAL_LEDGER_DUAL_WRITE:'1',
    NEXT_PUBLIC_APP_URL:appUrl, LINE_SHOP_CARD_PAYMENTS_ENABLED:'true',
    LINE_SHOP_CARD_LINK_SECRET:'synthetic-lambwolf-ci-link-secret-not-for-real-payment',
    LINE_CHANNEL_SECRET:'synthetic-ci-line-secret', LINE_CHANNEL_ACCESS_TOKEN:'synthetic-ci-line-token',
    ECPAY_MERCHANT_ID:merchantId, ECPAY_HASH_KEY:hashKey, ECPAY_HASH_IV:hashIV,
    ECPAY_PAYMENT_URL:'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_RETURN_URL:appUrl+'/return', ECPAY_ORDER_RESULT_URL:appUrl+'/result',
  };
  const previous = Object.entries(settings).map(([key]) => [key,process.env[key]] as const);
  Object.assign(process.env,settings);
  const messages: unknown[] = [];
  t.mock.method(globalThis,'fetch',async (input: unknown, init?: RequestInit) => {
    assert.equal(input,'https://api.line.me/v2/bot/message/push');
    assert.equal(init?.method,'POST');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer synthetic-ci-line-token');
    messages.push(JSON.parse(String(init?.body)));
    return new Response('{}',{status:200});
  });
  const { prisma: db } = await import('@/lib/prisma');
  try {
    const { registerLineShopPayment, lineShopPaymentUrl, startLineShopCardPayment } = await import('@/lib/line/shop-card-payment-service');
    const { POST } = await import('@/app/api/payments/ecpay/line-shop/callback/route');
    const actor = await db.user.create({data:{email:stamp+'@lambwolf.test',name:'CI warehouse',passwordHash:'not-a-login',role:'warehouse'}});
    const vendor = await db.vendor.upsert({where:{id:'db080f07-9c1c-427c-b7ea-2eb4be2fa42f'},
      create:{id:'db080f07-9c1c-427c-b7ea-2eb4be2fa42f',vendorId:'CI-LW-VENDOR',name:'CI fixture vendor'},update:{}});
    const wh = await db.warehouse.upsert({where:{code:'WH-MAIN'},create:{code:'WH-MAIN',name:'CI main'},update:{}});
    const quoteSku='FM-LW-Q45';
    const product = await db.product.create({data:{
      productId:'CI-LW-'+stamp,sku:'CI-LW-'+stamp,name:'CI Lambwolf counted toy',unit:'件',price:490,cost:318.5,
      category:'toys',vendorId:vendor.id,status:'active',notes:'[HQ供貨] order\n[HQ進貨] 件 1 1 -',
      priceTiers:{create:{sku:quoteSku,variantKey:quoteSku,shopifyVariantId:'CI-'+stamp,shopifySku:quoteSku,unit:'件',unitQty:1,price:490}},
    }});
    const order = await db.order.create({data:{
      orderNumber:'LINE-CI-LW-'+stamp,source:'line',externalStore:'line-chat',externalOrderId:stamp,
      status:'draft',paymentStatus:'unpaid',subtotal:439,shippingFee:60,total:499,
      shippingMethod:'convenience',shippingAddress:'CI TEST STORE',cvsBrand:'711',cvsStoreName:'CI TEST STORE',
      note:'收件人：CI SYNTHETIC\n手機：0900000000',
      items:{create:{productId:product.id,productName:product.name,sku:quoteSku,variantKey:quoteSku,unit:'件',quantity:1,unitPrice:439,subtotal:439}},
    }});
    const reload = () => db.order.findUniqueOrThrow({where:{id:order.id}});
    const release = () => db.$transaction(tx=>releaseLambwolfPreorderShipmentTx(tx,order.id,{userId:actor.id,name:actor.name},
      async()=> 'CI-LW-SHP-'+stamp));
    const balances = () => db.inventoryBalance.findMany({where:{productId:product.id}});
    const shipmentCount = () => db.shipment.count({where:{orderId:order.id}});
    await assert.rejects(release(),/不是已核帳/);
    await registerLineShopPayment(db,order,lineUserId);
    const payment = await db.lineShopPayment.findUniqueOrThrow({where:{orderId:order.id}});
    const link=lineShopPaymentUrl(payment);
    assert.ok(link);
    const token=new URL(link).searchParams.get('token')!;
    const start=await startLineShopCardPayment(token);
    assert.equal(start?.kind,'checkout');
    if(start?.kind!=='checkout') throw new Error('test checkout unavailable');
    assert.equal(start.form.fields.TotalAmount,'499');
    const trade = start.form.fields.MerchantTradeNo;
    const providerTradeNo='CI-LW-'+stamp;
    const notice = (override:Record<string,string>={})=>{
      const fields={MerchantID:merchantId,MerchantTradeNo:trade,TradeNo:providerTradeNo,TradeAmt:'499',RtnCode:'1',SimulatePaid:'0',...override};
      return {...fields,CheckMacValue:generateCheckMacValue(fields,hashKey,hashIV)};
    };
    const callback=async(fields:Record<string,string>)=>(await POST(new Request(appUrl+'/api/payments/ecpay/line-shop/callback',{
      method:'POST',body:new URLSearchParams(fields),
    }))).text();
    assert.equal(await callback(notice({TradeAmt:'1'})),'0|InvalidPayment');
    assert.equal(await callback(notice({SimulatePaid:'1'})),'1|OK');
    assert.equal((await reload()).paymentStatus,'unpaid');
    assert.deepEqual(await Promise.all([callback(notice()),callback(notice())]),['1|OK','1|OK']);
    const paid=await reload();
    assert.equal(paid.paymentStatus,'paid');
    assert.equal(paid.status,'draft');
    assert.ok(paid.paidAt);
    const ledger=await db.financialEvent.findMany({where:{orderId:order.id}});
    assert.equal(ledger.length,1);
    assert.equal(ledger[0].amountTwd,499);
    assert.equal(ledger[0].eventType,'payment_confirmed');
    assert.equal(messages.length,1);
    assert.equal(await shipmentCount(),0);
    assert.equal((await balances()).length,0);
    await assert.rejects(release(),/尚未核實入庫|實收數量不足/);
    assert.equal(await shipmentCount(),0);

    // Proceed through the existing checked-vendor-batch receipt workflow, with synthetic CI quantities only.
    const batchFields={vendorId:vendor.id,productId:[product.id]};
    let batch=await saveVendorBatch(db,actor.id,form({...batchFields,number:stamp,direct:'0',
      unit:['件'],quantity:['1'],version:[product.updatedAt.toISOString()]}),'order');
    const po=await createPurchaseOrder(db,{vendorBatchId:batch.id,vendorId:vendor.id,warehouseId:wh.id,
      supplierDocumentNumber:batch.number,createdById:actor.id,remindFromDate:new Date(),
      shippingCostCents:0,packagingCostCents:0,processingCostCents:0,taxAmountCents:0,discountAmountCents:0,
      note:null,attachments:[],items:[{productId:product.id,quantityGrams:1,rawAmountCents:31850}]});
    batch=await saveVendorBatch(db,actor.id,form({...batchFields,batchId:batch.id,revision:batch.revision,
      document:stamp+'-D1',shipped:['1'],received:['1']}),'delivery');
    const purchase=await db.purchaseOrder.findUniqueOrThrow({where:{id:po.id},include:{
      items:true,receipt:{include:{items:true}},receipts:{include:{items:true}},
    }});
    const plan=await loadBatchReceipt(db,purchase,actor.id);
    assert.ok(plan?.version);
    assert.deepEqual(plan.lines.map(x=>[x.unit,x.quantityGrams]),[['件',1]]);
    const submission={key:randomUUID(),lines:plan.lines,batchVersion:plan.version};
    const receipt=await receivePurchaseOrder(db,po.id,actor.id,submission);
    assert.ok(receipt?.receipt.id);
    assert.equal((await receivePurchaseOrder(db,po.id,actor.id,submission))?.alreadyReceived,true);
    assert.deepEqual((await balances()).map(x=>[x.quantity,x.unit]),[[1,'件']]);
    assert.equal(await db.inventoryTransaction.count({where:{productId:product.id,type:'purchase_in'}}),1);

    // Existing HQ release is used, not a duplicate implementation.
    const dispatch=await release();
    assert.equal(dispatch.kind,'created');
    if(dispatch.kind!=='created') throw new Error('test failed to create shipment');
    assert.equal((await release()).kind,'already_released');
    assert.equal(await shipmentCount(),1);
    assert.equal((await reload()).status,'confirmed');
    assert.deepEqual((await reload()).paidAt,paid.paidAt);
    assert.deepEqual((await balances()).map(x=>x.quantity),[1]);
    await db.shipment.update({where:{id:dispatch.shipmentId},data:{status:'shipped',shippedAt:new Date()}});
    await db.shipment.update({where:{id:dispatch.shipmentId},data:{status:'delivered',deliveredAt:new Date()}});
    assert.deepEqual((await balances()).map(x=>x.quantity),[0]);
    assert.equal(await db.inventoryTransaction.count({where:{productId:product.id,type:'sales_out'}}),1);
    assert.equal(await db.financialEvent.count({where:{orderId:order.id}}),1);
    await db.shipment.update({where:{id:dispatch.shipmentId},data:{status:'cancelled',cancelledAt:new Date()}});
    assert.deepEqual((await balances()).map(x=>x.quantity),[1]);
    assert.equal(await db.inventoryTransaction.count({where:{productId:product.id,type:'return_in'}}),1);
  } finally {
    // All immutable synthetic receipts and payment records are disposed with this CI database.
    for(const [key,value] of previous) if(value===undefined) delete process.env[key]; else process.env[key]=value;
    await db.$disconnect();
  }
});
