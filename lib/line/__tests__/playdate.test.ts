import { madeToOrderDemand, type ProductionOrder } from '../../inventory/made-to-order';
import { shipmentInventoryAdvisories } from '../../inventory/shipment-advisory';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { prisma } from '@/lib/prisma';
import { outstandingDemand } from '@/lib/inventory/outstanding-demand';
import { shopifySnapshot } from '@/lib/shopify/intake-policy';
import { persistShopifyIntake } from '@/lib/shopify/intake';
import type { LineShopCartItem, LineShopDraft } from '../chat-session';
import { asOrderItems, planLines, playdateCatalog, readyPlaydates, type LiveBundle } from '../playdate';
import { computeLineShopCartSummary, createLineShopOrder, priceLineShopOrderItems,
  buildLineShopCartMessages, isLineShopVariantCheckoutReady, resolveLineShopShipping } from '../shop-checkout';

// Synthetic catalog. No real store, product or stock identifiers are required here.
const fixture: [string,string,string,number,[string,string,number,number][]][] = [
  ["90000000000000","90000000000018","測試套組A",499,[["90000000000007","QA-81-30G",175,20],["90000000000010","QA-83-30G",125,20],["90000000000017","JC-90000000000025",250,0]]],
  ["90000000000001","90000000000019","測試套組B",749,[["90000000000015","JC-90000000000024",550,0],["90000000000005","QA-84-30G",110,20],["90000000000011","FUR-0562",165,20]]],
  ["90000000000002","90000000000020","測試套組C",999,[["90000000000016","JC-90000000000023",680,0],["90000000000012","FUR-0563",200,20],["90000000000008","QA-82-50G",350,20]]],
  ["90000000000003","90000000000021","測試套組D",849,[["90000000000013","JC-90000000000026",620,0],["90000000000007","QA-81-30G",175,20],["90000000000009","QA-82-30G",195,20]]],
  ["90000000000004","90000000000022","測試套組E",929,[["90000000000014","JC-90000000000027",680,0],["90000000000006","QA-85-30G",174,20],["90000000000007","QA-81-30G",175,20]]],
];
const allIds = fixture.map(f=>f[1]);
const gid = (id:string)=>'gid://shopify/ProductVariant/'+id;
function rows(active=true): LiveBundle[] {
  return fixture.map(([id,v,,price,parts])=>({
    id:gid(v),price:price.toFixed(2),requiresComponents:true,availableForSale:true,
    product:{id:'gid://shopify/Product/'+id,status:active?'ACTIVE':'DRAFT',
      onlineStoreUrl:active?'https://shop.invalid/products/'+id:null},
    productVariantComponents:{pageInfo:{hasNextPage:false},nodes:parts.map(([vid,sku,value,stock])=>({
      quantity:1, productVariant:{id:gid(vid),sku,price:value.toFixed(2),requiresComponents:false,
        availableForSale:true,inventoryItem:{tracked:!sku.startsWith('JC-')},
        sellableOnlineQuantity:stock,product:{status:'ACTIVE'}},
    }))},
  }));
}
function catalog(){
  const children = [...new Map(fixture.flatMap(r=>r[4]).map(p=>[p[0],p])).values()];
  return children.map(([id,sku,price])=>{
    const grams=sku.startsWith('JC-')?null:sku.startsWith('FUR-')?50:parseInt(sku.split('-').at(-1)!);
    const unit=grams?'g':'件';
    const productId=sku.startsWith('QA-82-')?'product-beef':'product-'+id;
    return {id:'tier-'+id,variantKey:'internal-'+id,productId,sku,shopifySku:sku,shopifyVariantId:id,
      status:'active',weightGrams:grams,price,unit,unitQty:1,bundleComponents:[],
      product:{id:productId,unit,status:'active',name:'test-'+sku,sku,category:grams?'treats':'toys',
        inventorySourceProductId:null,vendor:null}};
  });
}
function item(i:number,quantity=1):LineShopCartItem {
  const [productId,variantId,title,price]=fixture[i];
  return {productId,variantId,title,price,quantity,variantTitle:'單一規格',category:'all'};
}
function draft(items:LineShopCartItem[]):LineShopDraft {
  return {items,checkoutKey:'test-only',shippingMode:computeLineShopCartSummary(items).shippingMode};
}
function lines(items:LineShopCartItem[],snapshot=rows()){
  return planLines(priceLineShopOrderItems(items),snapshot);
}
type Entry={id:string;quantity:number;unitPrice:number;subtotal:number;sku:string;variantKey:string};
type Saved={id:string;total:number;subtotal:number;shippingFee:number;paymentStatus:string;status:string;
  omsStatus:string;fulfillmentStatus:string;items:{create:Entry[]};note:string};
function memory(t:TestContext,tiers=catalog()){
  const created:Saved[]=[];
  const data=rows();
  t.mock.method(playdateCatalog,'read',async()=>data);
  const tx={
    $executeRaw:async()=>0,
    productPriceTier:{findMany:async()=>tiers},
    order:{findUnique:async()=>created[0]??null,findFirst:async()=>null,
      create:async({data}:{data:Saved})=>{created.push({...data,id:'in-memory'});return created[0];}},
  };
  const db={productPriceTier:tx.productPriceTier,
    $transaction:async(fn:(q:typeof tx)=>unknown)=>fn(tx)} as unknown as typeof prisma;
  return {data,created,db,submit:(draft:LineShopDraft)=>createLineShopOrder('fixture',draft,db,async()=>null)};
}

test('disabled by default and drafts are excluded even when availableForSale is true',async()=>{
  assert.deepEqual(await playdateCatalog.read(allIds),[]);
  assert.deepEqual(readyPlaydates(allIds,rows(false),catalog()),[]);
  assert.deepEqual(readyPlaydates(allIds,rows(),catalog()),allIds);
  assert.equal(catalog().length,13);
});
for (const [i,[,variant,title,price,parts]] of fixture.entries()){
  test(title+' | one LINE cart row, 3 HQ lines, retry creates no second order',async t=>{
    const {created,data,submit,db}=memory(t);
    const d=draft([item(i)]);
    assert.equal(await isLineShopVariantCheckoutReady(variant,db),true);
    const flex=JSON.stringify(buildLineShopCartMessages(d));
    assert.ok(flex.includes(title) && flex.includes('超取免運') && !flex.includes('組合｜'));
    await submit(d);
    data.length=0; // Replayed checkout must return the original order even if stock changed.
    await submit(d);
    assert.equal(created.length,1);
    const o=created[0];
    assert.equal(o.status,'draft'); assert.equal(o.paymentStatus,'unpaid');
    assert.equal(o.fulfillmentStatus,'pending');
    assert.equal(o.subtotal,price);assert.equal(o.shippingFee,60);assert.equal(o.total,price+60);
    assert.deepEqual(o.items.create.map(r=>[r.sku,r.quantity,r.variantKey]),
      parts.map(([id,sku])=>[sku,1,'tier-'+id]));
    assert.equal(o.items.create.reduce((s,r)=>s+r.subtotal,0),price);
    assert.ok(o.note.includes(title));
  });
  test(title+' | simulated Shopify expanded order → existing HQ intake, no double split',async()=>{
    const tiers=catalog(), created:Saved[]=[];
    const data=asOrderItems(lines([item(i)]),tiers);
    const product=[...new Map(tiers.map(t=>[t.productId,{...t.product,sourceSku:null,
      priceTiers:tiers.filter(q=>q.productId===t.productId)}])).values()];
    const snapshot=shopifySnapshot({
      id:'1000'+i,created_at:'2027-01-02T00:00:00Z',updated_at:'2027-01-02T00:01:00Z',
      currency:'TWD',financial_status:'pending',subtotal_price:String(price),total_discounts:'0',
      total_shipping_price_set:{shop_money:{amount:'60'}},total_price:String(price+60),
      line_items:parts.map(([vid,sku],j)=>({id:String(j+1),variant_id:vid,sku,quantity:1,
        title:'test-'+sku,price:String(data[j].unitPrice)})),
    });
    let event:{status:string;payloadHash:string}|null=null;
    const tx={$executeRaw:async()=>0,
      shopifyWebhookEvent:{findUnique:async()=>event,upsert:async({create}:{create:{payloadHash:string}})=>{
        event={status:'RECEIVED',payloadHash:create.payloadHash};return {id:'e'};},
        update:async()=>{if(event)event.status='PROCESSED';}},
      order:{findUnique:async()=>null, create:async({data}:{data:Saved})=>{
        created.push(data);return {id:'only-order'};}},
      statusAuditLog:{create:async()=>({})}};
    const db={product:{findMany:async()=>product},$transaction:async(fn:(x:typeof tx)=>unknown)=>fn(tx)};
    const submit=()=>persistShopifyIntake(db as unknown as typeof prisma,{snapshot,shopDomain:'test.invalid',
      eventId:'event-'+i,topic:'orders/create'});
    assert.equal((await submit()).created,true);assert.equal((await submit()).disposition,'duplicate');
    assert.equal(created.length,1);
    const o=created[0];
    assert.equal(o.omsStatus,'NEW');assert.equal(o.status,'pending_review');
    assert.equal(o.subtotal,price);assert.equal(o.total,price+60);
    assert.deepEqual(o.items.create.map(r=>[r.sku,r.variantKey]),parts.map(([id,sku])=>[sku,'tier-'+id]));
    assert.equal(o.items.create.reduce((s,r)=>s+r.subtotal,0),price);
  });
  test(title+' | integer TWD allocation stable for 1, 2 and 5 sets',()=>{
    for(const n of [1,2,5]) {
      const d={...item(i,n),category:'five_pack' as const};
      const cart=computeLineShopCartSummary([d]);assert.equal(cart.eligibleQuantity,0);
      assert.equal(cart.discount,0);assert.equal(cart.subtotal,n*price);
      const live=rows();live[i].productVariantComponents.nodes.reverse();
      const p=lines([d],live);
      assert.equal(p.length,3); assert.ok(p.every(x=>Number.isSafeInteger(x.unitPrice)&&x.item.quantity===n));
      assert.equal(p.reduce((s,l)=>s+l.subtotal,0),n*price);
      assert.deepEqual(p.map(x=>x.unitPrice),lines([item(i)]).map(x=>x.unitPrice));
    }
  });
}
test('all 5 mixed, 15 lines, 13 unique variants, chicken 90g, beef 80g',async t=>{
  const {created,submit}=memory(t); const basket=fixture.map((_,i)=>item(i));
  await submit(draft(basket));
  assert.equal(created[0].total,4025);assert.equal(created[0].items.create.length,15);
  const tiers=catalog();
  const items=asOrderItems(lines(basket),tiers).map(line=>({...line,product:{
    ...tiers.find(q=>q.id===line.variantKey)!.product,
    priceTiers:tiers.filter(q=>q.productId===line.productId)}}));
  assert.equal(new Set(items.map(l=>l.variantKey)).size,13);
  const group={id:'g',references:['event'],items};
  const d=outstandingDemand([group],[]);
  assert.equal(d.complete,true);assert.equal(d.reserved.get('product-90000000000007'),90);
  assert.equal(d.reserved.get('product-beef'),80);
  const posted=outstandingDemand([group],[{reference:'event',productId:'product-beef',quantity:-80,reversal:null}]);
  assert.equal(posted.reserved.get('product-beef'),0);
});
test('shared stock includes loose packs, multiple sets and quantity',()=>{
  const live=rows();live[0].productVariantComponents.nodes[0].productVariant.sellableOnlineQuantity=2;
  const single={...item(0),variantId:'90000000000007',productId:'chicken',price:175};
  assert.equal(lines([item(0),item(3)],live).length,6);
  assert.throws(()=>lines([item(0),item(3),single],live),/BUNDLE/);
  assert.throws(()=>lines([item(0,2),item(4)],live),/BUNDLE/);
});
test('shipping threshold boundaries stay scoped to the five sets',()=>{
  assert.equal(resolveLineShopShipping(1199).mode,'home');
  assert.deepEqual([1198,1199,1598,1599].map(n=>{const s=resolveLineShopShipping(n,true);return [s.mode,s.fee];}),
    [['711',60],['711',0],['711',0],['home',0]]);
});
test('NT$1248 → free CVS in preview; a stale home address cannot pass',async t=>{
  const {created,submit}=memory(t);const d=draft([item(0),item(1)]);
  assert.equal(computeLineShopCartSummary(d.items).shippingMode,'711');
  const message=JSON.stringify(buildLineShopCartMessages(d));
  assert.ok(message.includes('7-ELEVEN 取貨免運') && !message.includes('已享宅配免運'));
  await assert.rejects(submit({...d,shippingMode:'home'}),/BUNDLE_SHIPPING/);assert.equal(created.length,0);
  await submit(d);assert.equal(created[0].total,1248);assert.equal(created[0].shippingFee,0);
  assert.equal(created[0].items.create.length,6);
});
test('mixed cart still discounts only five eligible single packs',()=>{
  const loose={...item(0,5),price:175,productId:'chicken',variantId:'90000000000007',category:'weekly' as const};
  const mixed=[item(0),loose];
  const p=lines(mixed);assert.equal(p.length,4);assert.equal(p.at(-1)?.unitPrice,158);
  assert.equal(p.reduce((s,r)=>s+r.subtotal,0),499+158*5);
});
test('wrong parent, edited price, fixed deal, bad quantity and stale id rejected',()=>{
  for(const delta of [{productId:'other'},{price:1},{fixedWeekly:true},{quantity:0},{quantity:-1},{quantity:2.5},{variantId:'other'}])
    assert.throws(()=>lines([{...item(0),...delta}]),/BUNDLE/);
});
test('unavailable, altered SKU, partial or nested component records are rejected',()=>{
  const changes:((r:LiveBundle)=>void)[]=[
    r=>{r.product.onlineStoreUrl=null;},r=>{r.requiresComponents=false;},r=>{r.price='450';},
    r=>{r.productVariantComponents.nodes[0].quantity=2;}, r=>{r.productVariantComponents.pageInfo.hasNextPage=true;},
    r=>{r.productVariantComponents.nodes.pop();},r=>{r.productVariantComponents.nodes[0].productVariant.sku='stale';},
    r=>{r.productVariantComponents.nodes[0].productVariant.availableForSale=false;},
    r=>{r.productVariantComponents.nodes[0].productVariant.requiresComponents=true;},
    r=>{r.productVariantComponents.nodes[0].productVariant.inventoryItem.tracked=false;},
    r=>{r.productVariantComponents.nodes[0].productVariant.sellableOnlineQuantity=0;},
  ];
  for (const change of changes) {const live=rows();change(live[0]);assert.throws(()=>lines([item(0)],live),/BUNDLE/);}
});
test('missing / duplicate / archived / conflicting HQ tiers do not create an order',async t=>{
  const tiers=catalog(); const {created,submit}=memory(t,tiers);const d=draft([item(0)]);
  const first=tiers.shift()!;
  const reject=async()=>{await assert.rejects(submit(d),/BUNDLE/);};
  await reject();tiers.push(first,{...first,id:'dup'});await reject();tiers.pop();
  first.status='archived';await reject();first.status='active';
  first.shopifySku='different';await reject();first.shopifySku=first.sku;
  first.weightGrams=50;await reject();assert.equal(created.length,0);
});
test('two sets and one ordinary bookable item keep variant keys and separate lines',async t=>{
  const {created,submit}=memory(t);
  const loose={...item(0),price:175,productId:'chicken',variantId:'90000000000007'};
  await submit(draft([item(2,2),loose]));
  const o=created[0];assert.equal(o.total,2173);assert.equal(o.items.create.length,4);
  assert.deepEqual(o.items.create.map(r=>r.quantity),[2,2,2,1]);
  assert.equal(o.items.create[3].variantKey,'internal-90000000000007');
});

test('ordinary checkout retains original variant key, amount, and no catalog call',async t=>{
  const {created,submit}=memory(t);
  const read=t.mock.method(playdateCatalog,'read',async()=>{throw new Error('must not fetch');});
  const loose={...item(0),title:'ordinary',price:175,productId:'chicken',variantId:'90000000000007'};
  await submit(draft([loose]));
  assert.equal(read.mock.callCount(),0);
  assert.equal(created[0].items.create.length,1);
  assert.equal(created[0].items.create[0].variantKey,'internal-90000000000007');
  assert.equal(created[0].total,235);
  assert.ok(!created[0].note.includes('組合｜'));
});
test('stale parent using an ordinary child ID cannot bypass bundle validation',async t=>{
  const {created,submit}=memory(t);
  await assert.rejects(submit(draft([{...item(0),variantId:'90000000000007'}])),/BUNDLE_UNAVAILABLE/);
  assert.equal(created.length,0);
});
test('ordinary checkout keeps the original consolidated HQ missing-title error',async t=>{
  const {created,submit}=memory(t,[]);
  const loose=(title:string)=>({...item(0),title,productId:'single',variantId:'single-'+title});
  await assert.rejects(submit(draft([loose('甲'),loose('乙')])),/SHOP_VARIANT_NOT_LINKED:甲、乙/);
  assert.equal(created.length,0);
});

import { normalizeShopifyProducts, selectLineShopVariant } from '../shop-catalog';
import { buildShopProductDetailMessages } from '../shop-flex';
import { revalidateLineShopDraft } from '../shop-checkout';
import { intakeSummary, type ShopifyOrderTopic } from '@/lib/shopify/intake-policy';

for (const [i,[productId,variantId,title,price,parts]] of fixture.entries()) {
  test(title+' | Shopify default title → LINE details, cart and server revalidation', () => {
    const raw = {id:productId, title, handle:title, tags:['fm-kind-bundle'],
      variants:[{id:variantId, title:'Default Title', price:String(price), available:true}]};
    const [product] = normalizeShopifyProducts({products:[raw]});
    assert.equal(product.variantTitle,'三件組');
    const chosen=selectLineShopVariant(product,variantId)!;
    assert.equal(chosen.variantTitle,'三件組');
    const details=JSON.stringify(buildShopProductDetailMessages(chosen));
    assert.ok(details.includes('三件組') && !details.includes('Default Title'));
    const cart=draft([{...item(i),variantTitle:chosen.variantTitle}]);
    const msg=JSON.stringify(buildLineShopCartMessages(cart));
    assert.ok(msg.includes(title+'｜三件組') && !msg.includes('Default Title'));
    assert.equal(revalidateLineShopDraft(cart,[product]).status,'valid');
    assert.equal(revalidateLineShopDraft(cart,[]).status,'unavailable');
    const [realSize]=normalizeShopifyProducts({products:[{...raw,variants:[{...raw.variants[0],title:'限定尺寸'}]}]});
    assert.equal(realSize.variantTitle,'限定尺寸');
    const [other]=normalizeShopifyProducts({products:[{...raw,id:'100'}]});
    assert.equal(other.variantTitle,'Default Title');
  });
  test(title+' | Shopify paid, older update, partial refund, cancellation and repeated notice',async()=>{
    const tiers=catalog(), pieces=asOrderItems(lines([item(i)]),tiers);
    const products=[...new Map(tiers.map(t=>[t.productId,{...t.product,sourceSku:null,
      priceTiers:tiers.filter(q=>q.productId===t.productId)}])).values()];
    type EventRow={id:string;status:string;payloadHash:string};
    const events=new Map<string,EventRow>();
    const orders: Array<Record<string,unknown> & {items:{create:Entry[]}}>=[];
    let audits=0;
    const tx={$executeRaw:async()=>0,
      shopifyWebhookEvent:{
        findUnique:async({where}:{where:{shopDomain_topic_eventId:{eventId:string}}})=>
          events.get(where.shopDomain_topic_eventId.eventId)??null,
        upsert:async({create}:{create:{eventId:string;payloadHash:string}})=>{
          const e={id:create.eventId,status:'RECEIVED',payloadHash:create.payloadHash};
          events.set(e.id,e);return e;},
        update:async({where,data}:{where:{id:string};data:{status:string}})=>Object.assign(events.get(where.id)!,data)},
      order:{findUnique:async()=>orders[0]??null,
        create:async({data}:{data:typeof orders[number]})=>{orders.push({...data,id:'only-order'});return orders[0];},
        update:async({data}:{data:Record<string,unknown>})=>Object.assign(orders[0],data)},
      orderItem:{count:async()=>orders[0]?.items.create.length??0,
        createMany:async()=>{throw new Error('items already present');}},
      statusAuditLog:{create:async()=>{audits++;}}},
      db={product:{findMany:async()=>products},$transaction:async(fn:(x:typeof tx)=>unknown)=>fn(tx)};
    const submit=async(minute:number,financial:string,topic:ShopifyOrderTopic,eventId:string,closed=false)=>{
      const stamp=new Date(Date.UTC(2027,0,2,0,minute)).toISOString();
      const snapshot=shopifySnapshot({id:'202701020'+i,created_at:'2027-01-02T00:00:00Z',updated_at:stamp,
        currency:'TWD',financial_status:financial,cancelled_at:closed?stamp:null,
        subtotal_price:String(price),total_price:String(price+60),total_discounts:'0',
        total_shipping_price_set:{shop_money:{amount:'60'}},
        line_items:parts.map(([vid,sku],j)=>({id:String(j+1),variant_id:vid,sku,quantity:1,
          title:'test-'+sku,price:String(pieces[j].unitPrice)}))});
      return persistShopifyIntake(db as unknown as typeof prisma,{snapshot,shopDomain:'test.invalid',eventId,topic});
    };
    const flag=(name:string)=> (orders[0].omsIssueFlags as {code:string;severity:string}[])
      .some(x=>x.code===name&&x.severity==='blocking');
    assert.equal((await submit(1,'pending','orders/create','first')).created,true);
    assert.equal(orders[0].paymentStatus,'unpaid');assert.ok(flag('PAYMENT_PENDING'));
    assert.equal((await submit(3,'paid','orders/paid','paid')).disposition,'saved');
    assert.equal(orders[0].paymentStatus,'paid');assert.equal(orders[0].omsStatus,'NEW');
    assert.equal((await submit(2,'pending','orders/updated','late')).disposition,'stale');
    assert.equal(orders[0].paymentStatus,'paid');
    await submit(4,'partially_refunded','orders/updated','part');
    assert.equal(orders[0].paymentStatus,'partial');assert.ok(flag('PAYMENT_REFUNDED'));
    await submit(5,'refunded','orders/updated','closed',true);
    assert.equal(orders[0].status,'cancelled');assert.equal(orders[0].paymentStatus,'refunded');
    assert.ok(flag('PAYMENT_REFUNDED')&&flag('ORDER_CANCELLED'));
    assert.equal((await submit(5,'refunded','orders/updated','closed',true)).disposition,'duplicate');
    assert.equal(orders.length,1);assert.equal(audits,1);assert.equal(orders[0].items.create.length,3);
    assert.equal(orders[0].total,price+60);assert.equal(orders[0].fulfillmentStatus,'pending');
    assert.ok(!['READY','FULFILLED'].includes(String(orders[0].omsStatus)));
    assert.equal(events.size,5);
  });
}
test('Shopify discount and shipping already in the source total are not deducted twice',()=>{
  const s=intakeSummary(shopifySnapshot({id:'601',currency:'TWD',financial_status:'paid',
    subtotal_price:'499',total_discounts:'51',total_price:'499',
    total_shipping_price_set:{shop_money:{amount:'0'}},updated_at:'2027-01-02T00:01:00Z',
    line_items:[{sku:'test',quantity:1,price:'550',total_discount:'51'}]}));
  assert.deepEqual([s.subtotal,s.discount,s.shippingFee,s.total],[499,51,0,499]);
});

for (const [i,sku] of [[1,'FUR-0562'],[2,'FUR-0563']] as const) {
  test(sku+' | made-to-order only when Shopify permits, and limited preorders stay limited',()=>{
    const live=rows(), row=live[i], chicken=row.productVariantComponents.nodes.find(e=>e.productVariant.sku===sku)!.productVariant;
    const plan=()=>lines([item(i,2)],live);
    chicken.inventoryPolicy='CONTINUE';
    for (const q of [0,-5,1]) {
      chicken.sellableOnlineQuantity=q;
      const out=plan();
      assert.equal(out.length,3);
      assert.equal(out.find(l=>l.component?.sku===sku)?.item.quantity,2);
    }
    chicken.availableForSale=false;assert.throws(plan,/BUNDLE/);
    chicken.availableForSale=true;chicken.product.status='DRAFT';assert.throws(plan,/BUNDLE/);
    chicken.product.status='ACTIVE';chicken.inventoryPolicy='DENY';
    chicken.sellableOnlineQuantity=1;assert.throws(plan,/BUNDLE/);
    chicken.sellableOnlineQuantity=2;assert.equal(plan().length,3);
    chicken.sellableOnlineQuantity=0;assert.throws(plan,/BUNDLE/);
    chicken.inventoryPolicy='CONTINUE';chicken.inventoryItem.tracked=false;
    assert.equal(plan().length,3);
    chicken.sku='FUR-0002';assert.throws(plan,/BUNDLE/);
  });
  test(sku+' | dispatch and pending production use one pack per set, no stock alert or double subtraction',()=>{
    const tiers=catalog(),combo=asOrderItems(lines([item(i,3)]),tiers);
    const group=combo.map(line=>({...line,product:{...tiers.find(q=>q.id===line.variantKey)!.product,
      inventoryBalances:[{quantity:-250,unit:'g',lastCountedAt:null}],
      priceTiers:tiers.filter(q=>q.productId===line.productId)}}));
    const pack=group.find(x=>x.sku===sku)!;
    assert.equal(pack.weightGrams,50);assert.equal(pack.quantity,3);
    assert.deepEqual(shipmentInventoryAdvisories([pack]),[]);
    assert.equal(shipmentInventoryAdvisories(group).length,1);
    const reserves=outstandingDemand([{id:'test',references:['test'],items:group}],[]);
    assert.ok(reserves.complete);assert.ok(!reserves.reserved.has(pack.productId));
    assert.equal(reserves.reserved.size,1);
    const o:ProductionOrder={id:'mock',orderNumber:'sample',status:'confirmed',paymentStatus:'paid',
      fulfillmentStatus:'pending',omsStatus:'READY',deletedAt:null,items:group,shipments:[]};
    assert.deepEqual(madeToOrderDemand([o]).rows.map(l=>l.grams),[150]);
    o.shipments=[{status:'shipped',items:[{...pack,quantity:1}]}];
    assert.deepEqual(madeToOrderDemand([o]).rows.map(l=>l.grams),[100]);
    o.shipments.push({status:'shipped',items:[{...pack,quantity:2}]});
    assert.deepEqual(madeToOrderDemand([o]).rows,[]);
    o.shipments=[];o.status='cancelled';assert.deepEqual(madeToOrderDemand([o]).rows,[]);
    o.status='confirmed';o.paymentStatus='refunded';assert.deepEqual(madeToOrderDemand([o]).rows,[]);
    const broken=structuredClone(o);broken.paymentStatus='paid';broken.items.find(y=>y.product.sku===sku)!.variantKey='invalid';
    assert.equal(madeToOrderDemand([broken]).complete,false);
  });
  test(sku+' | zero finished balance still checks supplier and other ingredients, LINE explains production',async t=>{
    const {created,data,submit}=memory(t);
    const row=data[i], pack=row.productVariantComponents.nodes.find(p=>p.productVariant.sku===sku)!.productVariant;
    pack.inventoryPolicy='CONTINUE';pack.sellableOnlineQuantity=0;
    const other=row.productVariantComponents.nodes.find(p=>p.productVariant.sku!==sku && p.productVariant.inventoryItem.tracked)!.productVariant;
    other.inventoryPolicy='CONTINUE';const stock=other.sellableOnlineQuantity;
    other.sellableOnlineQuantity=0;assert.throws(()=>lines([item(i)],data),/BUNDLE/);
    other.sellableOnlineQuantity=stock;
    const toy=row.productVariantComponents.nodes.find(p=>p.productVariant.sku.startsWith('JC-'))!.productVariant;
    toy.availableForSale=false;assert.throws(()=>lines([item(i)],data),/BUNDLE/);toy.availableForSale=true;
    const q=draft([item(i,2)]);const cart=JSON.stringify(buildLineShopCartMessages(q));
    assert.match(cart,/雞排接單現做/);assert.match(cart,/玩具接單後向廠商訂購/);
    assert.doesNotMatch(JSON.stringify(buildLineShopCartMessages(draft([item(0)]))),/雞排接單現做/);
    await submit(q);await submit(q);
    assert.equal(created.length,1);const order=created[0];
    assert.equal(order.items.create.find(x=>x.sku===sku)?.quantity,2);
    assert.match(order.note,/現做.*2 包.*4 片.*100g/);
    assert.equal(order.subtotal,fixture[i][3]*2);
  });
}


test('two cutlet sets: preserve product identity and rules for non-cutlet food',()=>{
  const mixed=rows();
  for (const n of mixed.flatMap(x=>x.productVariantComponents.nodes)) {
    const v=n.productVariant;
    if(v.sku==='FUR-0562' || v.sku==='FUR-0563') {
      v.inventoryPolicy='CONTINUE';v.sellableOnlineQuantity=0;
    }
  }
  assert.deepEqual(readyPlaydates(allIds,mixed,catalog()),allIds);
  const messed=catalog();
  messed.find(p=>p.sku==='FUR-0562')!.product.sku='FUR-0563';
  assert.deepEqual(readyPlaydates(allIds,mixed,messed),allIds.filter(id=>id!==allIds[1]));
  const held=structuredClone(mixed);
  held[2].product.status='DRAFT';
  assert.throws(()=>lines([item(2)],held),/BUNDLE/);
  const missingPolicy=structuredClone(mixed);
  delete missingPolicy[2].productVariantComponents.nodes[1].productVariant.inventoryPolicy;
  assert.throws(()=>lines([item(2)],missingPolicy),/BUNDLE/);
  const other=mixed[2].productVariantComponents.nodes[2].productVariant;
  other.inventoryPolicy='CONTINUE';other.sellableOnlineQuantity=0;
  assert.throws(()=>lines([item(2)],mixed),/BUNDLE/);
  assert.throws(()=>lines([item(1,0)],mixed),/BUNDLE/);
});

test('both cutlet flavours in one order: food grams and production packs are separate',async t=>{
  const {created,data,submit}=memory(t);
  for (const n of data.flatMap(x=>x.productVariantComponents.nodes)){
    const v=n.productVariant;
    if (v.sku==='FUR-0562' || v.sku==='FUR-0563') {
      v.inventoryPolicy='CONTINUE';v.sellableOnlineQuantity=-2;
    }
  }
  const basket=draft([item(1,3),item(2,2)]);
  const msg=JSON.stringify(buildLineShopCartMessages(basket));
  assert.equal(msg.split('雞排接單現做').length,2);
  await submit(basket);
  const o=created[0];assert.equal(o.items.create.length,6);
  assert.equal(o.subtotal,4245);
  assert.match(o.note,/雞肉原味 3 包（6 片，共 150g）/);
  assert.match(o.note,/牛肉紫薯 2 包（4 片，共 100g）/);
});

// Temporary branch for CI only. No credentials, real recipients, payment or external requests.
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
const ephemeral = process.env.CI === 'true' && process.env.NODE_ENV === 'test' &&
  /^postgresql:\/\/ci:[^@]+@127\.0\.0\.1:5432\/ci$/.test(process.env.DATABASE_URL ?? '') &&
  process.env.DIRECT_URL === process.env.DATABASE_URL && !process.env.LINE_SHOP_CARD_PAYMENTS_ENABLED;
const cases: [number[], number,number,number][] = [
  [[0],1,559,60],[[1],1,809,60],[[2],1,1059,60],[[3],1,909,60],[[4],1,989,60],
  [[0,1],1,1248,0],[[0,1,2,3,4],1,4025,0],[[0,1,2,3,4],2,8050,0],
];
for (const [ids,qty,expected,fee] of cases) {
  test('Playdate SQL | '+ids.map(i=>fixture[i][2]).join('+')+' x '+qty+' TWD '+expected,
    { skip:!ephemeral }, async t=>{
      const db = new PrismaClient();
      const rollback = new Error('test completed, rollback this case');
      const snapshot=rows();
      for (const node of snapshot) for(const {productVariant:part} of node.productVariantComponents.nodes) {
        if(['FUR-0562','FUR-0563'].includes(part.sku)) {
          part.sellableOnlineQuantity=0; part.inventoryPolicy='CONTINUE';
        }
      }
      t.mock.method(playdateCatalog,'read',async()=>snapshot);
      t.mock.method(globalThis,'fetch',async()=>{throw new Error('Unexpected external request')});
      const key=randomUUID();
      try {
        await assert.rejects(db.$transaction(async tx=>{
          const map=new Map<string,string>();
          const products=new Map<string,string>();
          for(const tier of catalog()){
            const {sku,shopifyVariantId,shopifySku,price,weightGrams,unit,productId}=tier;
            let id=products.get(productId);
            if(!id) {
              const p=await tx.product.create({data:{
                productId:randomUUID(),sku,name:'QA '+sku,category:tier.product.category,price,unit,
              }});
              products.set(productId,p.id);
              id=p.id;
            }
            const result=await tx.productPriceTier.create({data:{productId:id,variantKey:sku,
              sku,shopifyVariantId,shopifySku,price,weightGrams,unit}});
            map.set(sku,result.id);
          }
          assert.equal(map.size,13);
          // Keep the entire fixture under rollback while exercising the same Prisma queries and writes.
          const inner={$transaction:async (fn:(q:Prisma.TransactionClient)=>unknown)=>fn(tx)} as unknown as typeof prisma;
          const items=ids.map(i=>item(i,qty));
          const basket={...draft(items),recipientName:'測試用',phone:'0900000000',checkoutKey:key,
            addressOrStore:expected>=1599?'測試市測試路1號':'驗收門市',storeId:expected>=1599?undefined:'000000'};
          const submit=()=>createLineShopOrder('qa-'+key,basket,inner,async()=>null);
          const created=await submit();
          assert.equal((await submit()).id,created.id);
          const saved=await tx.order.findUniqueOrThrow({where:{id:created.id},include:{items:true}});
          assert.equal(await tx.order.count({where:{externalStore:'line-chat',externalOrderId:key}}),1);
          assert.equal(saved.shippingFee,fee);assert.equal(saved.subtotal,expected-fee);
          assert.equal(saved.total,expected); assert.equal(saved.status,'draft');
          assert.equal(saved.paymentStatus,'unpaid');assert.equal(saved.fulfillmentStatus,'pending');
          assert.equal(saved.shippingMethod,expected>=1599?'home':'convenience');
          assert.equal(saved.items.length,3*ids.length);
          assert.equal(saved.items.reduce((acc,it)=>acc+it.subtotal,0)+saved.shippingFee,expected);
          assert.deepEqual(saved.items.map(it=>it.sku).sort(),ids.flatMap(i=>fixture[i][4].map(p=>p[1])).sort());
          for(const it of saved.items){
            assert.equal(it.quantity,qty);assert.equal(it.variantKey,map.get(it.sku!));
            assert.equal(it.unitPrice*it.quantity,it.subtotal);
          }
          assert.equal((saved.note?.match(/現做/g)??[]).length, ids.filter(i=>i===1||i===2).length);
          assert.equal(await tx.lineShopPayment.count({where:{orderId:saved.id}}),0);
          await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
          assert.equal(await tx.inventoryTransaction.count({where:{productId:{in:[...products.values()]}}}),0);
          throw rollback;
        },{timeout:30000}), (error:unknown)=>error===rollback);
        assert.equal(await db.order.count({where:{externalStore:'line-chat',externalOrderId:key}}),0);
      } finally {await db.$disconnect();}
    });
}


import { generateCheckMacValue } from '@/lib/payments/ecpay/check-mac';
// Payment checks follow the repository's existing synthetic callback integration test.
// The DB is CI-only, every HTTP call is intercepted. No external merchant or LINE recipient.
for (const [ids,qty,expected,fee] of cases) {
test('Playdate card | '+ids.map(i=>fixture[i][2]).join('+')+' x '+qty+' TWD '+expected,
  {skip:!ephemeral},async t=>{
  const databaseUrl=process.env.DATABASE_URL;
  const url = new URL(databaseUrl!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');

  const appUrl = 'https://line-shop-ci.example.test';
  const lineUserId = 'U' + randomUUID().replace(/-/g,'');
  const products=new Map<string,string>();
  const merchantId = 'synthetic-merchant';
  const hashKey = 'synthetic-ci-key';
  const hashIV = 'synthetic-ci-iv';
  const settings = {
    APP_ENV: 'production',
    EXTERNAL_EFFECTS_MODE: 'enabled',
    NEXT_PUBLIC_APP_URL: appUrl,
    LINE_SHOP_CARD_PAYMENTS_ENABLED: 'true',
    LINE_SHOP_CARD_LINK_SECRET: 'synthetic-ci-link-secret-do-not-use-outside-tests',
    LINE_CHANNEL_SECRET: 'synthetic-ci-line-secret',
    LINE_CHANNEL_ACCESS_TOKEN: 'synthetic-ci-line-token',
    ECPAY_MERCHANT_ID: merchantId,
    ECPAY_HASH_KEY: hashKey,
    ECPAY_HASH_IV: hashIV,
    ECPAY_PAYMENT_URL: 'https://payment.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_RETURN_URL: appUrl + '/return',
    ECPAY_ORDER_RESULT_URL: appUrl + '/result',
  };
  const previous = Object.entries(settings).map(([key]) => [key, process.env[key]] as const);
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, settings);

  const sent: unknown[] = [];
  let tradeStatus = '0';
  let queried = 0;
  t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    if (input === 'https://payment.ecpay.com.tw/Cashier/QueryTradeInfo/V5') {
      queried += 1;
      assert.equal(init?.method, 'POST');
      const request = new URLSearchParams(String(init?.body));
      assert.equal(request.get('MerchantID'), merchantId);
      assert.ok(request.get('CheckMacValue'));
      const values = {
        MerchantID: merchantId,
        MerchantTradeNo: request.get('MerchantTradeNo')!,
        TradeAmt: String(expected),
        TradeStatus: tradeStatus,
      };
      return new Response(new URLSearchParams({
        ...values, CheckMacValue: generateCheckMacValue(values, hashKey, hashIV),
      }));
    }
    assert.equal(input, 'https://api.line.me/v2/bot/message/push');
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer synthetic-ci-line-token');
    sent.push(JSON.parse(String(init?.body)));
    return new Response('{}', { status: 200 });
  });


  let orderId: string | undefined;
  t.after(async () => {
    try {
      if (orderId) {
        await prisma.automationJob.deleteMany({ where: { entityId: orderId } });
        await prisma.lineShopPaymentAttempt.deleteMany({ where: { payment: { orderId } } });
        await prisma.lineShopPayment.deleteMany({ where: { orderId } });
        await prisma.order.delete({ where: { id: orderId } });
      }
    } finally {
      if(products.size)await prisma.product.deleteMany({where:{id:{in:[...products.values()]}}});
      await prisma.$disconnect();
    }
  });

  const { lineShopPaymentUrl, startLineShopCardPayment } =
    await import('@/lib/line/shop-card-payment-service');
  const { POST } = await import('@/app/api/payments/ecpay/line-shop/callback/route');
  const { POST: browserReturn, GET: browserBack } = await import('@/app/api/payments/ecpay/line-shop/return/route');

  const tx=prisma;
  const key=randomUUID();
  const snapshot=rows();
      for (const node of snapshot) for(const {productVariant:part} of node.productVariantComponents.nodes) {
        if(['FUR-0562','FUR-0563'].includes(part.sku)) {
          part.sellableOnlineQuantity=0; part.inventoryPolicy='CONTINUE';
        }
      }
      t.mock.method(playdateCatalog,'read',async()=>snapshot);

  const map=new Map<string,string>();

          for(const tier of catalog()){
            const {sku,shopifyVariantId,shopifySku,price,weightGrams,unit,productId}=tier;
            let id=products.get(productId);
            if(!id) {
              const p=await tx.product.create({data:{
                productId:randomUUID(),sku,name:'QA '+sku,category:tier.product.category,price,unit,
              }});
              products.set(productId,p.id);
              id=p.id;
            }
            const result=await tx.productPriceTier.create({data:{productId:id,variantKey:sku,
              sku,shopifyVariantId,shopifySku,price,weightGrams,unit}});
            map.set(sku,result.id);
          }
          assert.equal(map.size,13);

  const items=ids.map(i=>item(i,qty));
          const basket={...draft(items),recipientName:'測試用',phone:'0900000000',checkoutKey:key,
            addressOrStore:expected>=1599?'測試市測試路1號':'驗收門市',storeId:expected>=1599?undefined:'000000'};

  const submit=()=>createLineShopOrder(lineUserId,basket,prisma,async()=>null);
  const order=await submit();
  const orderNumber=order.orderNumber;
  orderId=order.id;
  assert.equal(order.total,expected);
  assert.equal(order.shippingFee,fee);
  assert.equal(order.paymentStatus,'unpaid');
  assert.equal((await submit()).id,order.id);
  const checks=await prisma.orderItem.findMany({where:{orderId}});
  assert.equal(checks.length,ids.length*3);
  assert.equal(checks.reduce((sum,c)=>sum+c.subtotal,0)+order.shippingFee,expected);
  const payment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  const link = lineShopPaymentUrl(payment);
  assert.ok(link);
  const token = new URL(link).searchParams.get('token');
  assert.ok(token);
  const starts = await Promise.all([startLineShopCardPayment(token), startLineShopCardPayment(token)]);
  assert.equal(starts.filter(result => result?.kind === 'pending').length, 1);
  const checkout = starts.find(result => result?.kind === 'checkout');
  assert.equal(checkout?.form.fields.TotalAmount, String(expected));
  assert.equal(checkout?.form.fields.MerchantTradeNo, payment.merchantTradeNo);
  assert.equal(queried, 0);

  const age = new Date(Date.now() - 11 * 60 * 1000);
  await prisma.lineShopPaymentAttempt.update({
    where: { merchantTradeNo: payment.merchantTradeNo }, data: { createdAt: age },
  });
  assert.equal((await startLineShopCardPayment(token))?.kind, 'pending');
  assert.equal(queried, 1);
  assert.equal((await startLineShopCardPayment(token))?.kind, 'pending');
  assert.equal(queried, 1);
  assert.equal(await prisma.lineShopPaymentAttempt.count({ where: { paymentId: payment.id } }), 1);

  tradeStatus = '10200095';
  await prisma.lineShopPaymentAttempt.update({
    where: { merchantTradeNo: payment.merchantTradeNo }, data: { checkedAt: age },
  });
  const resumed = await startLineShopCardPayment(token);
  assert.equal(resumed?.kind, 'checkout');
  if (resumed?.kind !== 'checkout') throw new Error('Expected to resume the existing order');
  const retryTradeNo = resumed.form.fields.MerchantTradeNo;
  assert.notEqual(retryTradeNo, payment.merchantTradeNo);
  assert.equal(resumed.form.fields.TotalAmount, String(expected));
  assert.equal(queried, 2);
  assert.equal(await prisma.lineShopPayment.count({ where: { orderId } }), 1);
  assert.equal((await prisma.lineShopPaymentAttempt.findUniqueOrThrow({
    where: { merchantTradeNo: payment.merchantTradeNo },
  })).status, 'closed_unpaid');

  const providerTradeNo = 'ci-' + randomUUID();
  function notice(overrides: Record<string, string> = {}) {
    const fields = {
      MerchantID: merchantId, MerchantTradeNo: retryTradeNo, TradeNo: providerTradeNo,
      TradeAmt: String(expected), RtnCode: '1', SimulatePaid: '0', ...overrides,
    };
    return { ...fields, CheckMacValue: generateCheckMacValue(fields, hashKey, hashIV) };
  }
  async function callback(fields: Record<string, string>) {
    const request = new Request(appUrl + '/api/payments/ecpay/line-shop/callback', {
      method: 'POST', body: new URLSearchParams(fields),
    });
    const response = await POST(request);
    assert.equal(response.status, 200);
    return response.text();
  }

  assert.equal(await callback({ ...notice(), TradeAmt: '1' }), '0|InvalidPayment');
  assert.equal(await callback(notice({ TradeAmt: '1' })), '0|InvalidPayment');
  assert.equal(await callback(notice({ SimulatePaid: '1' })), '1|OK');
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).paymentStatus, 'unpaid');
  assert.deepEqual(sent, []);

  async function returnHtml(fields: Record<string, string>) {
    return (await browserReturn(new Request(appUrl + '/api/payments/ecpay/line-shop/return', {
      method:'POST', body:new URLSearchParams(fields),
    }))).text();
  }
  assert.match(await browserBack().text(), /付款結果確認中/);
  assert.match(await returnHtml(notice()), /付款結果確認中/);
  assert.equal((await prisma.order.findUniqueOrThrow({ where:{id:orderId} })).paymentStatus,'unpaid');
  assert.deepEqual(sent, []);
  assert.match(await returnHtml({...notice(),TradeAmt:'1'}), /付款結果確認中/);

  assert.deepEqual(await Promise.all([callback(notice()), callback(notice())]), ['1|OK', '1|OK']);
  const recordedOrder = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  assert.equal(recordedOrder.paymentStatus, 'paid');
  assert.equal(recordedOrder.shippingFeeType, fee ? 'prepaid' : 'free');
  assert.equal(recordedOrder.fulfillmentStatus, 'pending');
  assert.notEqual(recordedOrder.omsStatus,'READY');
  assert.equal(await prisma.inventoryTransaction.count({where:{productId:{in:[...products.values()]}}}),0);
  assert.equal(recordedOrder.total, expected);
  const recordedPayment = await prisma.lineShopPayment.findUniqueOrThrow({ where: { orderId } });
  assert.equal(recordedPayment.status, 'paid');
  assert.ok(recordedOrder.paidAt);
  assert.deepEqual(recordedOrder.paidAt, recordedPayment.paidAt);
  assert.equal(recordedPayment.providerTradeNo, providerTradeNo);
  assert.equal((await prisma.lineShopPaymentAttempt.findUniqueOrThrow({
    where: { merchantTradeNo: retryTradeNo },
  })).status, 'paid');
  assert.equal((await startLineShopCardPayment(token))?.kind, 'paid');

  assert.match(await returnHtml(notice()), /付款已確認/);
  assert.match(await returnHtml(notice({ TradeAmt:String(expected-1) })), /付款結果確認中/);
  assert.match(await returnHtml(notice({ SimulatePaid:'1' })), /付款結果確認中/);
  assert.match(await browserBack().text(), /付款結果確認中/);
  const jobs = await prisma.automationJob.findMany({ where: { entityId: orderId } });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].status, 'completed');
  assert.equal(jobs[0].attempts, 1);
  assert.deepEqual(sent, [{
    to: lineUserId,
    messages: [{ type: 'text', text: `訂單 ${orderNumber} 已收到 NT$${expected.toLocaleString('zh-TW')}，我們會接續處理。` }],
  }]);
});

}
