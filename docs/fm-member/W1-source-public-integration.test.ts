// Standalone contract probe: intentional RED cases, NOT a production entry point.
// Run explicitly: node --import tsx --test docs/fm-member/W1-source-public-integration.test.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it } from 'node:test';
import { loadVerifiedWeeklySources } from '../../lib/line/weekly-source-loader';
import { weeklyPublicFeed } from '../../lib/line/weekly-public';
import { publishWeeklySurfaces } from '../../lib/line/weekly-public-surfaces';
import type { WeeklySources } from '../../lib/line/weekly-sources';
import type { WeeklySourceExpectation, WeeklySourceReceipt } from '../../lib/line/weekly-source-revision';
const startsAt = Date.parse('2026-12-14T09:00:00+08:00');
const endsAt = startsAt + 604800000;
const productId = '101', variantId = '102';
const price = 12500, sale = 11250;
const picks = [{ productId, variantId, price, sale }];
// Independent expected selection, not generated from the system under test.
const revision = createHash('sha256').update(JSON.stringify(['weekly-v1',startsAt,endsAt,picks])).digest('hex');
const expectation: WeeklySourceExpectation = { startsAt, scope:'synthetic-shop', revisions:{shopify:'s2',hq:'h2',supplier:'v2'} };
function fixture() {
  const title='合成新版', variantTitle='50g';
  const variant = {
    legacyResourceId:variantId, title:variantTitle, price:'125.00',availableForSale:true,inventoryQuantity:3,
    product:{legacyResourceId:productId,title,vendor:'synthetic',productType:'care',status:'ACTIVE',onlineStoreUrl:'https://example.invalid/item'},
    barcodes:{nodes:[]}, inventoryItem:{tracked:true,unitCost:{amount:'50',currencyCode:'TWD'}}
  };
  const pack = {unit:'件',unitQty:1,weightGrams:50,cost:50,variantId};
  const term = {...pack,reference:'synthetic',productId,productTitle:title,variantTitle,currency:'TWD',validFrom:startsAt,validUntil:endsAt,
    floorRequired:false,floor:null,barcode:null,stockVerified:true,packCostVerified:true,discountApproved:true,poolVerified:false,expenses:null};
  const s: WeeklySources = {
    currency:'TWD',variants:[variant],tiers:[{...pack,status:'active',productStatus:'active',price:125,policy:'variant',pooled:false}],
    terms:[term],sales:[],salesComplete:true,previous:{startsAt:startsAt-604800000,productIds:[]},
    campaigns:{startsAt,checked:true,excludedProducts:[],excludedVariants:[],fivePackProducts:[]}
  };
  const receipt = (source:WeeklySourceReceipt['source']):WeeklySourceReceipt => ({
    source,revision:expectation.revisions[source],startsAt,scope:expectation.scope,readOnly:true,verified:true
  });
  const receipts = {shopify:receipt('shopify'),hq:receipt('hq'),supplier:receipt('supplier')};
  const photos = [{productId,variantId,imageUrl:'https://cdn.shopify.com/s/files/1/new.jpg'}];
  const approval = {status:'approved' as const,revision,startsAt,endsAt,discountId:'synthetic'};
  const discount = {status:'active' as const,id:'synthetic',currency:'TWD',startsAt,endsAt,prices:picks};
  const calls = {shopify:0,hq:0,supplier:0};
  const load = () => loadVerifiedWeeklySources({
    shopify:async()=>{calls.shopify++;return {receipt:receipts.shopify,data:{currency:s.currency,variants:s.variants,sales:s.sales,salesComplete:s.salesComplete,previous:s.previous,campaigns:s.campaigns}};},
    hq:async()=>{calls.hq++;return {receipt:receipts.hq,data:{tiers:s.tiers}};},
    supplier:async()=>{calls.supplier++;return {receipt:receipts.supplier,data:{terms:s.terms}};}
  },expectation);
  const publish = (loaded:WeeklySources|null,now=startsAt) => publishWeeklySurfaces(()=>loaded ? weeklyPublicFeed(loaded,[],approval,discount,photos,now) : null);
  const golden = {version:2,revision,currency:'TWD',startsAt,endsAt,products:[{
    productId,variantId,title,variantTitle,imageUrl:photos[0].imageUrl,priceMinor:price,saleMinor:sale
  }]};
  return {s,variant,term,photos,receipts,calls,load,publish,golden};
}
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
it('W1 composition: fixed expected receipts -> public offer -> same two surfaces equals independent golden',async()=>{
  const f=fixture(); const result=await f.publish(await f.load());
  assert.deepEqual(f.calls,{shopify:1,hq:1,supplier:1});
  assert.ok(result); assert.equal(result.homepage,result.weeklyPage);
  assert.deepEqual(result.homepage,f.golden); assert.equal(digest(result.weeklyPage),digest(f.golden));
});
it('W1 composition: honest old HQ receipt cannot publish either surface',async()=>{
  const f=fixture(); f.receipts.hq.revision='h1'; const loaded=await f.load();
  assert.equal(loaded,null); assert.equal(await f.publish(loaded),null);
});
it('W1 composition: duplicated sole variant from same source cannot publish either surface',async()=>{
  const f=fixture(); f.s.variants=[f.variant,structuredClone(f.variant)];
  assert.equal(await f.publish(await f.load()),null);
});
it('W1 composition: Taipei 09:00 inclusive and next Monday 09:00 exclusive in each process TZ',async()=>{
  const f=fixture(); const loaded=await f.load(); assert.ok(loaded);
  const zone=process.env.TZ;
  if(zone==='Asia/Taipei') assert.equal(new Date(startsAt).getTimezoneOffset(),-480);
  if(zone==='Europe/Lisbon') assert.equal(new Date(startsAt).getTimezoneOffset(),0);
  assert.equal(await f.publish(loaded,Date.parse('2026-12-14T08:00:00+08:00')),null);
  assert.equal(await f.publish(loaded,startsAt-1),null);
  assert.deepEqual((await f.publish(loaded,startsAt))?.homepage,f.golden);
  assert.deepEqual((await f.publish(loaded,endsAt-1))?.homepage,f.golden);
  assert.equal(await f.publish(loaded,endsAt),null);
});
it('W1 composition: after public projection, source writes cannot mutate either frozen view',async()=>{
  const f=fixture(); const result=await f.publish(await f.load()); assert.ok(result);
  f.variant.product.title='changed after projection'; f.term.productTitle='changed after projection';
  f.photos[0].imageUrl='https://cdn.shopify.com/s/files/1/other.jpg';
  assert.throws(()=>{(result.homepage.products[0] as {title:string}).title='overwrite';},TypeError);
  assert.deepEqual(result.homepage,f.golden); assert.deepEqual(result.weeklyPage,f.golden);
  assert.equal(f.variant.product.title,'changed after projection');
});
it('RED W1: new receipts must not silently authorize stale title and image with otherwise exact IDs and prices',async()=>{
  const f=fixture(); f.variant.product.title='合成舊版'; f.term.productTitle='合成舊版';
  f.photos[0].imageUrl='https://cdn.shopify.com/s/files/1/old.jpg';
  const loaded=await f.load();
  assert.ok(loaded,'fixture must reach projection with matching receipts');
  const actual=await f.publish(loaded);
  assert.equal(actual,null,'unbound stale display content must not publish: '+JSON.stringify(actual?.homepage.products));
});
it('RED W1: source mutation after verified load but before projection must not replace the verified display',async()=>{
  const f=fixture(); const loaded=await f.load(); assert.ok(loaded);
  f.variant.product.title='changed before projection'; f.term.productTitle='changed before projection';
  const actual=await f.publish(loaded);
  // A detached verified snapshot is acceptable; fail-closed is also safe. Never publish changed data.
  if(actual!==null) assert.deepEqual(actual.homepage,f.golden,'post-load unverified mutation leaked to publication');
});

it('W1 composition: successful S1 is unchanged when a later attempt is rejected; no partial publication object',async()=>{
  const f=fixture(); const first=await f.publish(await f.load()); assert.ok(first);
  f.receipts.hq.revision='h1';
  const next=await f.publish(await f.load());
  assert.equal(next,null);
  assert.equal(first.homepage,first.weeklyPage);
  assert.deepEqual(first.homepage,f.golden);
  // No cache/store here: whether an HTTP caller retains S1 or hides both is not tested.
});
