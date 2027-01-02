import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATSHOME_RUNTIME_DOMAIN, CATSHOME_RUNTIME_PROBE_QUERY, CATSHOME_INSTALLATION_QUERY, assessCatshomeRuntimeProbe, probeCatshomeRuntime, requireCatshomeRuntimeInstallation } from '../catshome-runtime-probe';
function fixture() {
  return {data:{
    shop:{myshopifyDomain:CATSHOME_RUNTIME_DOMAIN},
    currentAppInstallation:{id:'gid://shopify/AppInstallation/1066339467641',accessScopes:[{handle:'read_merchant_managed_fulfillment_orders'}]},
    nodes:[
      {id:'gid://shopify/ProductVariant/68622234321273',sku:'FM-CATSHOME-TF-3',price:'599.00',product:{id:'gid://shopify/Product/16104969306489'},inventoryItem:{tracked:false}},
      {id:'gid://shopify/ProductVariant/68622234354041',sku:'FM-CATSHOME-TF-6',price:'999.00',product:{id:'gid://shopify/Product/16104969306489'},inventoryItem:{tracked:false}},
    ],
    fulfillmentOrders:{nodes:[{status:'CLOSED',lineItems:{nodes:[{requiresShipping:true,totalQuantity:2,remainingQuantity:0}]}}]},
  }};
}
test('exact runtime app/store/scope and two expected untracked variants; no actual Catshome group claim',()=>{
  const r=assessCatshomeRuntimeProbe(fixture());assert.equal(r.prerequisitesVerified,true);assert.equal(r.safeToFulfill,false);assert.equal(r.catshomeOrderGroupVerified,false);
});
test('different connector app even with same scope/store/correct product is NOT runtime proof',()=>{
  const f=fixture();f.data.currentAppInstallation.id='gid://shopify/AppInstallation/99999';
  const r=assessCatshomeRuntimeProbe(f);assert.equal(r.expectedInstallation,false);assert.equal(r.expectedScope,true);assert.equal(r.prerequisitesVerified,false);
});
test('wrong scope, variant identity, tracked flag, price and duplicate variant fail closed',()=>{
  const f=fixture();f.data.currentAppInstallation.accessScopes=[];assert.equal(assessCatshomeRuntimeProbe(f).prerequisitesVerified,false);
  const wrong=fixture();wrong.data.nodes[0].sku='OTHER';assert.equal(assessCatshomeRuntimeProbe(wrong).variantsMatch,false);
  const tracked=fixture();tracked.data.nodes[0].inventoryItem.tracked=true;assert.equal(assessCatshomeRuntimeProbe(tracked).variantsMatch,false);
  const price=fixture();price.data.nodes[1].price='1099.00';assert.equal(assessCatshomeRuntimeProbe(price).variantsMatch,false);
  const duplicate=fixture();duplicate.data.nodes[1]=duplicate.data.nodes[0];assert.equal(assessCatshomeRuntimeProbe(duplicate).variantsMatch,false);
});
test('empty group query only proves access, not actual structure; invalid quantities and GraphQL partial error block',()=>{
  const f=fixture();f.data.fulfillmentOrders.nodes=[];
  const r=assessCatshomeRuntimeProbe(f);assert.equal(r.groupReadAuthorized,true);assert.equal(r.groupSampleValid,false);assert.equal(r.prerequisitesVerified,false);
  const invalid=fixture();invalid.data.fulfillmentOrders.nodes[0].lineItems.nodes[0].remainingQuantity=3;assert.equal(assessCatshomeRuntimeProbe(invalid).groupSampleValid,false);
  const err=assessCatshomeRuntimeProbe({...fixture(),errors:[{message:'private error'}]});assert.equal(err.prerequisitesVerified,false);assert.ok(!JSON.stringify(err).includes('private error'));
});
test('runtime fetch only exact store/query: no mutation, recipient, tracking, order identity or redirect',async()=>{
  const token='FAKE_TEST_TOKEN';let calls=0;
  const request:typeof fetch=async(url,init)=>{
    calls++;assert.equal(url,'https://'+CATSHOME_RUNTIME_DOMAIN+'/admin/api/2026-07/graphql.json');
    assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('X-Shopify-Access-Token'),token);
    assert.equal(JSON.parse(String(init?.body)).query,calls===1?CATSHOME_INSTALLATION_QUERY:CATSHOME_RUNTIME_PROBE_QUERY);
    assert.doesNotMatch(CATSHOME_RUNTIME_PROBE_QUERY,/mutation|name|email|phone|address|tracking|orderId/i);
    return new Response(JSON.stringify(fixture()));
  };
  const r=await probeCatshomeRuntime({domain:CATSHOME_RUNTIME_DOMAIN,token},request);
  assert.equal(r.prerequisitesVerified,true);assert.ok(!JSON.stringify(r).includes(token));
  await assert.rejects(probeCatshomeRuntime({domain:'attacker.myshopify.com',token},request));assert.equal(calls,2);
});
test('runtime failures redact token and raw response',async()=>{
  const config={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_SECRET'};
  for(const status of [401,403,429,500])await assert.rejects(probeCatshomeRuntime(config,async()=>new Response('private error FAKE_SECRET',{status})),(e:unknown)=> e instanceof Error&&!e.message.includes('FAKE_SECRET')&&!e.message.includes('private error'));
});

test('installation guard queries no order or product before confirming exact HQ app and scope',async()=>{
  const cfg={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'};
  const request:typeof fetch=async(_url,init)=>{
    assert.equal(JSON.parse(String(init?.body)).query,CATSHOME_INSTALLATION_QUERY);
    assert.doesNotMatch(CATSHOME_INSTALLATION_QUERY,/order|product|variant|customer|tracking|mutation/i);
    return new Response(JSON.stringify(fixture()));
  };
  await requireCatshomeRuntimeInstallation(cfg,request);
  const wrong=fixture();wrong.data.currentAppInstallation.id='gid://shopify/AppInstallation/99999';
  await assert.rejects(requireCatshomeRuntimeInstallation(cfg,async()=>new Response(JSON.stringify(wrong))),/未確認/);
  const noScope=fixture();noScope.data.currentAppInstallation.accessScopes=[];
  await assert.rejects(requireCatshomeRuntimeInstallation(cfg,async()=>new Response(JSON.stringify(noScope))),/未確認/);
});

test('exacts-only preflight prevents any variant or anonymous group query on wrong app or absent scope',async()=>{
  const cfg={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'};
  const wrong=fixture(); wrong.data.currentAppInstallation.id='gid://shopify/AppInstallation/99999';
  const missing=fixture(); missing.data.currentAppInstallation.accessScopes=[];
  const foreign=fixture(); foreign.data.shop.myshopifyDomain='another.myshopify.com';
  for(const f of [wrong,missing,foreign]) {
    let calls=0;
    await assert.rejects(probeCatshomeRuntime(cfg,async(_url,init)=>{
      calls++; assert.equal(JSON.parse(String(init?.body)).query,CATSHOME_INSTALLATION_QUERY);
      return new Response(JSON.stringify(f));
    }),/未確認/);
    assert.equal(calls,1);
  }
});
test('a changed app or scope in the second combined response cannot pass the probe',async()=>{
  let calls=0;
  const wrong=fixture(); wrong.data.currentAppInstallation.id='gid://shopify/AppInstallation/99999';
  const result=await probeCatshomeRuntime({domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'},async(_url,init)=>{
    calls++; assert.equal(JSON.parse(String(init?.body)).query,calls===1?CATSHOME_INSTALLATION_QUERY:CATSHOME_RUNTIME_PROBE_QUERY);
    return new Response(JSON.stringify(calls===1?fixture():wrong));
  });
  assert.equal(calls,2); assert.equal(result.prerequisitesVerified,false);
});
