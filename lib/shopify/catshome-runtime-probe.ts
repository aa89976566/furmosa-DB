/** Verify the existing, specific HQ Shopify Admin installation without printing
 * a token, access-scope list, order ID, customer data, or fulfillment ID. */
export const CATSHOME_RUNTIME_DOMAIN = 'gt3bch-em.myshopify.com';
const INSTALLATION = 'gid://shopify/AppInstallation/1066339467641';
const PRODUCT = 'gid://shopify/Product/16104969306489';
const SCOPE = 'read_merchant_managed_fulfillment_orders';
const TARGETS = [
  { id:'gid://shopify/ProductVariant/68622234321273', sku:'FM-CATSHOME-TF-3', price:599 },
  { id:'gid://shopify/ProductVariant/68622234354041', sku:'FM-CATSHOME-TF-6', price:999 },
] as const;
export const CATSHOME_INSTALLATION_QUERY = 'query CatshomeInstallationCheck { shop { myshopifyDomain } currentAppInstallation { id accessScopes { handle } } }';
export const CATSHOME_RUNTIME_PROBE_QUERY = `query CatshomeRuntimeSourceProbe($ids:[ID!]!) {
  shop { myshopifyDomain }
  currentAppInstallation { id accessScopes { handle } }
  nodes(ids:$ids) { ... on ProductVariant { id sku price product { id } inventoryItem { tracked } } }
  fulfillmentOrders(first:1, includeClosed:true) {
    nodes { status lineItems(first:1) { nodes { requiresShipping totalQuantity remainingQuantity } } }
  }
}`;
function object(v:unknown):Record<string,unknown> {
  return v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
}
function safeQty(v:unknown):v is number {
  return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
}
function assessInstallation(raw:unknown) {
  const response=object(raw);
  const errorsClear=!('errors' in response)||(Array.isArray(response.errors)&&response.errors.length===0);
  const data=object(response.data), app=object(data.currentAppInstallation);
  const storeMatch=errorsClear&&object(data.shop).myshopifyDomain===CATSHOME_RUNTIME_DOMAIN;
  const expectedInstallation=errorsClear&&app.id===INSTALLATION;
  const expectedScope=errorsClear&&Array.isArray(app.accessScopes)&&app.accessScopes.some(s=>object(s).handle===SCOPE);
  return {errorsClear,data,storeMatch,expectedInstallation,expectedScope};
}
export function assessCatshomeRuntimeProbe(raw:unknown) {
  const {errorsClear,data,storeMatch,expectedInstallation,expectedScope}=assessInstallation(raw);
  const variants=Array.isArray(data.nodes)?data.nodes.map(object):[];
  const variantsMatch=errorsClear&&variants.length===TARGETS.length&&TARGETS.every(expected=>{
    const matches=variants.filter(v=>v.id===expected.id);
    if(matches.length!==1)return false;
    const v=matches[0];
    const price=typeof v.price==='string'&&/^\d+(?:\.\d{1,2})?$/.test(v.price)?Number(v.price):NaN;
    return v.sku===expected.sku&&price===expected.price&&object(v.product).id===PRODUCT&&object(v.inventoryItem).tracked===false;
  });
  const groups=object(data.fulfillmentOrders).nodes;
  const groupReadAuthorized=errorsClear&&Array.isArray(groups)&&groups.length<=1;
  // The sampled (ordinary) group is anonymous proof of source structure. Zero
  // groups is only query-access evidence, NOT actual group-shape evidence.
  const groupSampleValid=groupReadAuthorized&&Array.isArray(groups)&&groups.length===1&&groups.every(g=>{
    const group=object(g), lines=object(group.lineItems).nodes;
    if(typeof group.status!=='string'||!Array.isArray(lines)||lines.length!==1)return false;
    return lines.every(item=>{
      const l=object(item);
      return typeof l.requiresShipping==='boolean'&&safeQty(l.totalQuantity)&&l.totalQuantity>0&&safeQty(l.remainingQuantity)&&l.remainingQuantity<=l.totalQuantity;
    });
  });
  return {storeMatch,expectedInstallation,expectedScope,variantsMatch,groupReadAuthorized,groupSampleValid,
    prerequisitesVerified:storeMatch&&expectedInstallation&&expectedScope&&variantsMatch&&groupReadAuthorized&&groupSampleValid,
    // A separate product-specific order/group test is still needed.
    catshomeOrderGroupVerified:false as const,safeToFulfill:false as const};
}
export class CatshomeRuntimeProbeError extends Error {}
async function requestRuntimeRead(config:{domain:string;token:string}, query:string, variables:Record<string,unknown>,request:typeof fetch) {
  if(config.domain.trim().toLowerCase()!==CATSHOME_RUNTIME_DOMAIN||!config.token.trim()) {
    throw new CatshomeRuntimeProbeError('HQ 店家網域或既有唯讀憑證不符；停止。');
  }
  let response:Response;
  try {
    response=await request(`https://${CATSHOME_RUNTIME_DOMAIN}/admin/api/2026-07/graphql.json`,{
      method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json','X-Shopify-Access-Token':config.token},
      body:JSON.stringify({query,variables}),
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8_000),
    });
  }catch{throw new CatshomeRuntimeProbeError('HQ Shopify 唯讀連線失敗；未取得驗證。');}
  if(!response.ok)throw new CatshomeRuntimeProbeError('HQ Shopify 唯讀授權或連線尚未通過；未修改資料。');
  let raw:unknown;try{raw=await response.json()}catch{throw new CatshomeRuntimeProbeError('HQ Shopify 唯讀回應格式無效。');}
  return raw;
}
/** Guard the product-specific source lookup before any order read. The
 * configured token must be for the exact installation approved by the owner. */
export async function requireCatshomeRuntimeInstallation(config:{domain:string;token:string},request:typeof fetch=fetch):Promise<void> {
  const raw=await requestRuntimeRead(config,CATSHOME_INSTALLATION_QUERY,{},request);
  const { errorsClear,storeMatch,expectedInstallation,expectedScope }=assessInstallation(raw);
  if(!errorsClear||!storeMatch||!expectedInstallation||!expectedScope) {
    throw new CatshomeRuntimeProbeError('HQ 未確認為已核准的 Shopify App 與唯讀權限；保持廠商直寄待分流。');
  }
}
export async function probeCatshomeRuntime(config:{domain:string;token:string}, request:typeof fetch=fetch) {
  // Never read even anonymous source-group data using a different app.
  await requireCatshomeRuntimeInstallation(config,request);
  return assessCatshomeRuntimeProbe(await requestRuntimeRead(config,CATSHOME_RUNTIME_PROBE_QUERY,{ids:TARGETS.map(v=>v.id)},request));
}

