import { getShopifyAdminAccessToken, shopifyAdminAuthConfigFromEnv } from './admin-access-token.ts';

// Only the public classification dimensions are returned; never credentials,
// product notes, cost, inventory, customer data or unverified candidate types.
const familyLabels: Record<string, string> = { food:'食品', toy:'寵物玩具', care:'清潔與照護', health:'保健營養', apparel:'穿戴用品', travel:'外出用品', feeding:'飲食用品', habitat:'寵物居家', home:'一般居家用品', lifestyle:'生活選物', charity:'公益選物', bundle:'組合商品' };
const subtypeLabels: Record<string,string> = { plush:'絨毛玩具', snuffle:'藏食與嗅聞', squeak:'發聲與響紙', tug:'拉扯互動', fetch:'拋接互動', 'chew-toy':'啃咬玩具', puzzle:'益智玩具', 'cat-wand':'逗貓棒', scratcher:'抓磨用品', 'lick-mat':'舔食墊', treat:'零食', dried:'肉乾與凍乾', main:'主食', side:'副食', topper:'拌餐', hay:'牧草', toilet:'如廁清潔', shampoo:'洗毛精', conditioner:'潤絲精', oral:'口腔護理', groom:'梳毛工具', grooming:'梳毛清潔', skin:'皮膚護理', eye:'眼部護理', ear:'耳部護理', nursing:'照護墊', bandana:'圍巾與圍兜', clothing:'服飾', accessory:'配件', harness:'胸背帶', leash:'牽繩', carrier:'外出包', stroller:'推車', collar:'項圈', bowl:'餐碗', fountain:'飲水機', filter:'濾芯', feeder:'餵食器', bed:'床墊與窩', cage:'籠具', bedding:'墊材', hideout:'躲藏屋', candle:'蠟燭', magnet:'磁鐵', collectible:'收藏擺飾', 'home-textile':'居家布品', tableware:'生活餐具', card:'卡片', portrait:'客製畫', booking:'預約服務' };
const speciesLabels: Record<string,string> = { dog:'狗狗', cat:'貓咪', rabbit:'兔兔', 'guinea-pig':'天竺鼠', chinchilla:'龍貓', hamster:'倉鼠', 'sugar-glider':'蜜袋鼯', hedgehog:'刺蝟', ferret:'雪貂', 'small-animal':'小動物' };
const stages: Record<string,string> = { weaning:'離乳', young:'幼齡', adult:'成年', senior:'高齡', all:'全齡' };
const sizes: Record<string,string> = { small:'小型犬', medium:'中型犬', large:'大型犬', all:'全體型' };
const statusLabels: Record<string,string> = { variant_source:'依個別規格設定', unknown:'待核', measurements_required:'需依實際尺寸核對', not_applicable:'不適用', existing_tag:'現有標籤（非原廠重新查驗）' };
function labels(value: unknown, map: Record<string,string>): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === 'string' && Object.hasOwn(map,v)).map(v=>map[v]!))] : [];
}
export type PimDisplay = { family:string; subtypes:string[]; audience:string; species:string[]; age:string; body:string; ageTags:string[]; sizeTags:string[]; };
export function parsePimDisplay(raw: unknown): PimDisplay | null {
  let obj: unknown;
  try { obj=typeof raw==='string'?JSON.parse(raw):raw; } catch { return null; }
  if (!obj || typeof obj !== 'object') return null;
  const p=obj as Record<string,unknown>;
  if (p.version!==1 || typeof p.family!=='string' || !Object.hasOwn(familyLabels,p.family)) return null;
  const human=p.audience==='human';
  const ageTags = !human && p.ageStatus==='existing_tag' && Array.isArray(p.ageTags) ? [...new Set(p.ageTags.flatMap(tag=>{
    if(typeof tag!=='string') return [];
    const m=/^fm-age-(.+)-(weaning|young|adult|senior|all)$/.exec(tag);
    return m && Object.hasOwn(speciesLabels,m[1]!) && Object.hasOwn(stages,m[2]!) ? [speciesLabels[m[1]!]+'・'+stages[m[2]!]] : [];
  }))] : [];
  return {
    family:familyLabels[p.family]!, subtypes:p.subtypeStatus==='review'||p.subtypeStatus==='unclassified'?[]:labels(p.subtypes,subtypeLabels),
    audience:human?'人用':p.audience==='pet'?'寵物用':'待核',
    species:human?[]:labels(p.species,speciesLabels),
    age:human?'不適用':statusLabels[String(p.ageStatus)]??'待核',
    body:human?'不適用':statusLabels[String(p.sizeStatus)]??'待核',
    ageTags, sizeTags:!human && p.sizeStatus==='existing_tag'?labels(p.dogSizeTags,sizes):[],
  };
}
export function linePimSummary(pim: PimDisplay): string {
  return [pim.family, ...pim.subtypes.slice(0,2)].join('｜');
}
export function canonicalPimNodeId(raw: string, type: 'Product'|'ProductVariant'): string | null {
  const match=/^\d+$/.test(raw)?raw:raw.match(new RegExp('^gid://shopify/'+type+'/(\\d+)$'))?.[1];
  return match ? 'gid://shopify/'+type+'/'+match : null;
}
type Entry={ productId:string; pim:PimDisplay };
const QUERY=`query ReadPim($ids:[ID!]!) {
  nodes(ids:$ids) {
    id
    ... on Product { metafield(namespace:"furmosa",key:"pim_v1"){value} }
    ... on ProductVariant { product { id metafield(namespace:"furmosa",key:"pim_v1"){value} } }
  }
}`;
export async function fetchPimNodes(ids: string[], config: {domain:string;token:string}, request:typeof fetch=fetch):Promise<Map<string,Entry>> {
  const domain=config.domain.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)||!config.token.trim()) throw new Error('Shopify PIM 未連線');
  const unique=[...new Set(ids)];
  if (unique.length>500 || unique.some(id=>!/^gid:\/\/shopify\/(Product|ProductVariant)\/\d+$/.test(id))) throw new Error('PIM 查詢身分超出安全範圍');
  const out=new Map<string,Entry>();
  for(let i=0;i<unique.length;i+=100){
    const batch=unique.slice(i,i+100);
    const response=await request('https://'+domain+'/admin/api/2026-10/graphql.json',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json','X-Shopify-Access-Token':config.token},body:JSON.stringify({query:QUERY,variables:{ids:batch}}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500)});
    if(!response.ok) throw new Error('PIM 無法讀取');
    const data=await response.json() as {errors?:unknown;data?:{nodes?:Array<null|{id?:string;metafield?:{value?:unknown};product?:{id?:string;metafield?:{value?:unknown}}}>}};
    if(data.errors||!Array.isArray(data.data?.nodes)) throw new Error('PIM 回傳不完整');
    for(const node of data.data.nodes){
      if(!node?.id||!batch.includes(node.id)) continue;
      const product=node.id.startsWith('gid://shopify/ProductVariant/')?node.product:node;
      const productId=product?.id;
      if(!product||!productId||!/^gid:\/\/shopify\/Product\/\d+$/.test(productId)) continue;
      const pim=parsePimDisplay(product.metafield?.value);
      if(pim) out.set(node.id,{productId,pim});
    }
  }
  return out;
}
// Production-only, using the existing read_products credential. Preview and
// tests do not contact the production store; failure leaves the existing catalog usable.
export async function readProductionPim(ids:string[]):Promise<Map<string,Entry>> {
  if(process.env.APP_ENV!=='production'||!ids.length) return new Map();
  try{
    const auth=shopifyAdminAuthConfigFromEnv();
    const token=await getShopifyAdminAccessToken(auth);
    return await fetchPimNodes(ids,{domain:auth.domain,token});
  }catch{ return new Map(); }
}
