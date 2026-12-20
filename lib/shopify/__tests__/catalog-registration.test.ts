import assert from 'node:assert/strict';
import test from 'node:test';
import { existingCatalogRegistrations, missingProfileReason } from '../catalog-registration.ts';
import type { HqCatalogProduct, ShopifyCatalogProduct } from '../catalog-sync.ts';
const shop: ShopifyCatalogProduct = {id:'p',title:'雞霸',status:'ACTIVE',variants:[
  {id:'gid://shopify/ProductVariant/11',sku:'CK-01',title:'原味',price:165},
  {id:'gid://shopify/ProductVariant/12',sku:'CK-02',title:'牛紫薯',price:200},
]};
function hq(variant: string, sku: string, state = 'active', tierStatus = 'active'): HqCatalogProduct {
  return { id:'hq-'+variant,productId:'PROD-'+variant,name:'雞霸',status:state,price:165,sourceSku:null,
    priceTiers:[{id:'tier-'+variant,status:tierStatus,sku:'CANONICAL-'+variant,shopifySku:sku,shopifyVariantId:variant,weightGrams:50,unit:'g',unitQty:1,price:165}] };
}
test('exact IDs count separately registered split HQ parents even when canonical SKU differs',()=>{
  assert.deepEqual(existingCatalogRegistrations([shop],[hq('11','ck-01'),hq('12','CK-02')]).map(x=>x.state),['active','active']);
});
test('exact draft is existing registration but not permission to activate',()=>{
  assert.equal(existingCatalogRegistrations([shop],[hq('11','CK-01','draft')])[0]?.state,'draft');
});
test('archived tier is not a live registration, inactive and SKU mismatches held',()=>{
  assert.deepEqual(existingCatalogRegistrations([shop],[hq('11','CK-01','active','archived')]),[]);
  assert.equal(existingCatalogRegistrations([shop],[hq('11','CK-01','inactive')])[0]?.state,'review');
  assert.equal(existingCatalogRegistrations([shop],[hq('11','WRONG')])[0]?.state,'review');
});
test('duplicate claims are held, not accepted',()=>{
  const duplicate=hq('11','CK-01');duplicate.id='dup';duplicate.priceTiers[0]!.id='dup-tier';
  assert.equal(existingCatalogRegistrations([shop],[hq('11','CK-01'),duplicate])[0]?.state,'review');
});
test('a name or SKU without exact variant ID is not registration proof',()=>{
  const wrong=hq('99','CK-01');assert.deepEqual(existingCatalogRegistrations([shop],[wrong]),[]);
});
test('legacy exact procurement cost evidence is distinguished from absent or unrelated price',()=>{
  const product=structuredClone(shop);product.content={description:'',imageUrl:null,productType:'food',fields:{'custom.procurement_record':JSON.stringify({procurement:{average_goods_cost_per_pack_twd:84.95},variant_map:[{shopify_variant_id:'11',sku:'CK-01'}]})}};
  assert.equal(missingProfileReason(product),'PROFILE_REQUIRED_WITH_COST_EVIDENCE');
  product.content.fields['custom.procurement_record']=JSON.stringify({procurement:{average_goods_cost_per_pack_twd:84.95},variant_map:[{shopify_variant_id:'99',sku:'CK-01'}]});
  assert.equal(missingProfileReason(product),'PROFILE_REQUIRED');
  product.content.fields['custom.procurement_record']=JSON.stringify({charityPartner:{source:'supplier'},components:[{id:'11',price:165}]});
  assert.equal(missingProfileReason(product),'PROFILE_REQUIRED_WITH_COMPONENT_EVIDENCE');
});

test('duplicate live SKU remains review even if one variant has an exact binding',()=>{
  const duplicate=structuredClone(shop);duplicate.variants[1]!.sku='CK-01';
  assert.equal(existingCatalogRegistrations([duplicate],[hq('11','CK-01')])[0]?.state,'review');
});
