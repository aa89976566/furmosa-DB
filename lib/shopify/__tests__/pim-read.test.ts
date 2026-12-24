import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalPimNodeId, fetchPimNodes, linePimSummary, parsePimDisplay } from '../pim-read.ts';
const input={version:1,family:'toy',audience:'pet',species:['dog'],subtypes:['snuffle'],subtypeStatus:'existing_catalog',candidateSubtypes:['plush'],ageStatus:'unknown',sizeStatus:'measurements_required',dogSizeTags:['all']};
test('PIM display only carries existing classification, not candidate or unknown claims',()=>{
  const result=parsePimDisplay(JSON.stringify(input))!;
  assert.equal(linePimSummary(result),'寵物玩具｜藏食與嗅聞');
  assert.deepEqual(result.sizeTags,[]);
  assert.equal(result.age,'待核');
  assert.deepEqual(parsePimDisplay({...input,audience:'human'})?.species,[]);
  assert.equal(parsePimDisplay({...input,audience:'human'})?.body,'不適用');
  assert.deepEqual(parsePimDisplay({...input,subtypeStatus:'review'})?.subtypes,[]);
  assert.equal(parsePimDisplay({version:2,family:'toy'}),null);
});
test('PIM reads only exact Shopify identity and rejects partial GraphQL errors',async()=>{
  const id=canonicalPimNodeId('12','ProductVariant')!;
  const productId=canonicalPimNodeId('22','Product')!;
  const mock:typeof fetch=async (_url,init)=>{
    assert.match(String(init?.body),/furmosa/);
    assert.match(String(init?.body),/pim_v1/);
    return Response.json({data:{nodes:[{id,product:{id:productId,metafield:{value:JSON.stringify(input)}}},{id:'gid://shopify/ProductVariant/999',product:{id:productId,metafield:{value:JSON.stringify(input)}}}]}});
  };
  const map=await fetchPimNodes([id],{domain:'test.myshopify.com',token:'test'},mock);
  assert.equal(map.size,1);
  assert.equal(map.get(id)?.productId,productId);
  assert.equal(canonicalPimNodeId('gid://shopify/Product/12','ProductVariant'),null);
  await assert.rejects(fetchPimNodes([id],{domain:'test.myshopify.com',token:'test'},async()=>Response.json({errors:[{}],data:{nodes:[]}})),/不完整/);
});
