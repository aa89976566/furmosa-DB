import { isMadeToOrderHqProduct } from '../inventory/shipment-advisory';
import type { LineShopCartItem } from './chat-session';
import { getShopifyAdminAccessToken, shopifyAdminAuthConfigFromEnv } from '../shopify/admin-access-token';
import { supplierConsignmentSnapshot, type SupplierConsignmentVendor } from '../vendor-consignment-snapshot';

// LINE only. Never run this transform on Shopify order lines (already expanded).
type Part = { id: string; sku: string; retail: number; grams: number | null };
type Spec = { product: string; title: string; price: number; parts: Part[] };
const specs = new Map<string,Spec>([
  ['90000000000018', { product: '90000000000000', title: '測試套組A', price: 499,
    parts: [
      { id: '90000000000007', sku: 'QA-81-30G', retail: 175, grams: 30 },
      { id: '90000000000010', sku: 'QA-83-30G', retail: 125, grams: 30 },
      { id: '90000000000017', sku: 'JC-90000000000025', retail: 250, grams: null },
    ] }],
  ['90000000000019', { product: '90000000000001', title: '測試套組B', price: 749,
    parts: [
      { id: '90000000000015', sku: 'JC-90000000000024', retail: 550, grams: null },
      { id: '90000000000005', sku: 'QA-84-30G', retail: 110, grams: 30 },
      { id: '90000000000011', sku: 'FUR-0562', retail: 165, grams: 50 },
    ] }],
  ['90000000000020', { product: '90000000000002', title: '測試套組C', price: 999,
    parts: [
      { id: '90000000000016', sku: 'JC-90000000000023', retail: 680, grams: null },
      { id: '90000000000012', sku: 'FUR-0563', retail: 200, grams: 50 },
      { id: '90000000000008', sku: 'QA-82-50G', retail: 350, grams: 50 },
    ] }],
  ['90000000000021', { product: '90000000000003', title: '測試套組D', price: 849,
    parts: [
      { id: '90000000000013', sku: 'JC-90000000000026', retail: 620, grams: null },
      { id: '90000000000007', sku: 'QA-81-30G', retail: 175, grams: 30 },
      { id: '90000000000009', sku: 'QA-82-30G', retail: 195, grams: 30 },
    ] }],
  ['90000000000022', { product: '90000000000004', title: '測試套組E', price: 929,
    parts: [
      { id: '90000000000014', sku: 'JC-90000000000027', retail: 680, grams: null },
      { id: '90000000000006', sku: 'QA-85-30G', retail: 174, grams: 30 },
      { id: '90000000000007', sku: 'QA-81-30G', retail: 175, grams: 30 },
    ] }],
]);
export const isPlaydate = (id: string) => specs.has(id);
export function playdateLabel(productId:string, variantId:string, title:string) {
  return specs.get(variantId)?.product === productId &&
    (title === 'Default Title' || title === '單一規格') ? '三件組' : title;
}
export const isPlaydateProduct = (id: string) => [...specs.values()].some(s => s.product === id);
const fail = (): never => { throw new Error('SHOP_BUNDLE_UNAVAILABLE'); };
const gid = (id: string) => 'gid://shopify/ProductVariant/' + id;
// Exact Playdate components only. Other 50 g snacks remain stock-controlled.
const cutlets = new Map([
  ['FUR-0562', '雞肉原味'],
  ['FUR-0563', '牛肉紫薯'],
]);
const madeFresh = (p: Part) => p.grams === 50 && cutlets.has(p.sku) && isMadeToOrderHqProduct(p.sku);
export function playdateDeliveryNote(items: LineShopCartItem[]) {
  const combos = items.flatMap(i => specs.get(i.variantId)?.parts ?? []);
  if (!combos.length) return '';
  return (combos.some(madeFresh) ? '雞排接單現做，' : '') + '玩具接單後向廠商訂購，確認後通知預計出貨日。';
}
type Component = {
  inventoryPolicy?: 'CONTINUE' | 'DENY';
  id: string; sku: string; price: string; requiresComponents: boolean; availableForSale: boolean;
  product: { status: string }; inventoryItem: { tracked: boolean }; sellableOnlineQuantity: number;
};
export type LiveBundle = {
  id: string; price: string; requiresComponents: boolean; availableForSale: boolean;
  product: { id: string; status: string; onlineStoreUrl: string | null };
  productVariantComponents: { pageInfo: { hasNextPage: boolean };
    nodes: { quantity: number; productVariant: Component }[] };
};
const query = `query Playdate($ids:[ID!]!){nodes(ids:$ids){...on ProductVariant{id price requiresComponents availableForSale product{id status onlineStoreUrl} productVariantComponents(first:4){pageInfo{hasNextPage} nodes{quantity productVariant{id sku price inventoryPolicy inventoryItem{tracked} sellableOnlineQuantity requiresComponents availableForSale product{status}}}}}}}`;

// Empty by default. Allow only specific vendor-confirmed, made-to-order variants.
// Test runs inject fixtures at this boundary. No production lookups from Preview.
export const playdateCatalog = {
  async read(ids: string[]): Promise<LiveBundle[]> {
    const allowed = new Set((process.env.LINE_PLAYDATE_VARIANTS ?? '').split(',').map(id => id.trim()));
    const selected = [...new Set(ids)].filter(id => isPlaydate(id) && allowed.has(id));
    if (!selected.length || process.env.APP_ENV !== 'production') return [];
    const config = shopifyAdminAuthConfigFromEnv();
    const domain = config.domain.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) return [];
    const token = await getShopifyAdminAccessToken(config);
    const response = await fetch('https://' + domain + '/admin/api/2026-10/graphql.json', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables: { ids: selected.map(gid) } }), redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return [];
    const json = await response.json() as { errors?: unknown; data?: { nodes?: LiveBundle[] } };
    const nodes = json.data?.nodes;
    if (json.errors || !Array.isArray(nodes) || nodes.length !== selected.length ||
        nodes.some((n,i) => n?.id !== gid(selected[i]))) return [];
    return nodes;
  },
};

function verify(id: string, rows: LiveBundle[]) {
  const spec = specs.get(id) ?? fail();
  const matches = rows.filter(r => r?.id === gid(id));
  const row = matches[0];
  if (matches.length !== 1 || !row.requiresComponents || !row.availableForSale ||
      row.product.id !== 'gid://shopify/Product/' + spec.product || row.product.status !== 'ACTIVE' ||
      !row.product.onlineStoreUrl || Number(row.price) !== spec.price ||
      row.productVariantComponents.pageInfo.hasNextPage !== false ||
      row.productVariantComponents.nodes.length !== spec.parts.length) fail();
  const parts = spec.parts.map(part => {
    const edge = row.productVariantComponents.nodes.find(e => e?.productVariant?.id === gid(part.id));
    if (!edge || edge.quantity !== 1) return fail();
    const v = edge.productVariant;
    if (v.product.status !== 'ACTIVE' || v.availableForSale !== true || v.requiresComponents !== false ||
        v.sku !== part.sku || Number(v.price) !== part.retail || typeof v.inventoryItem?.tracked !== 'boolean') fail();
    // Never override a tracked, capped Shopify variant. Untracked toys still require supplier approval.
    const tracked = v.inventoryItem.tracked;
    const onDemand = madeFresh(part) && (!tracked || v.inventoryPolicy === 'CONTINUE');
    if (!tracked && part.grams !== null && !onDemand) fail();
    const checkQuantity = tracked && !onDemand;
    if (checkQuantity && (!Number.isSafeInteger(v.sellableOnlineQuantity) || v.sellableOnlineQuantity < 1)) fail();
    return { ...part, stock: checkQuantity ? v.sellableOnlineQuantity : Infinity };
  });
  return { ...spec, parts };
}

// Allocate one set first. Largest remainder, integer TWD; stable tie-break by variant.
function allocation(spec: Spec) {
  const total = spec.parts.reduce((s,p) => s + p.retail, 0);
  const a = spec.parts.map((p,i) => ({ i, id: p.id, amount: Math.floor(p.retail * spec.price / total),
    remainder: (p.retail * spec.price) % total }));
  const left = spec.price - a.reduce((s,p) => s + p.amount, 0);
  const order = [...a].sort((a,b) => b.remainder - a.remainder || a.id.localeCompare(b.id));
  for (let i=0; i<left; i++) order[i].amount++;
  return a.map(p => p.amount);
}
export type Priced = { item: LineShopCartItem; unitPrice: number; subtotal: number };
export type Planned = Priced & { component?: Part; parent?: string };

export function planLines(lines: Priced[], rows: LiveBundle[]): Planned[] {
  const demand = new Map<string,number>();
  const supply = new Map<string,number>();
  const count = (id: string, q: number) => {
    const sum = (demand.get(id) ?? 0) + q;
    if (!Number.isSafeInteger(q) || q < 1 || sum > 2147483647) fail();
    demand.set(id,sum);
  };
  const out: Planned[] = [];
  for (const line of lines) {
    const {item, unitPrice, subtotal} = line;
    const id = item.variantId;
    if (!isPlaydate(id)) {
      if (isPlaydateProduct(item.productId)) fail();
      count(id,item.quantity);
      out.push(line);
      continue;
    }
    const spec = verify(id,rows);
    if (item.productId !== spec.product || item.price !== spec.price || unitPrice !== spec.price ||
        item.fixedWeekly || !Number.isSafeInteger(subtotal) || subtotal !== unitPrice * item.quantity) fail();
    const prices = allocation(spec);
    spec.parts.forEach((p,i) => {
      count(p.id,item.quantity);
      supply.set(p.id, Math.min(supply.get(p.id) ?? Infinity, p.stock));
      out.push({item:{...item,variantId:p.id}, component:p, parent:id,
        unitPrice:prices[i],subtotal:prices[i]*item.quantity});
    });
  }
  for (const [id,stock] of supply) if ((demand.get(id) ?? 0) > stock) fail();
  if (out.reduce((s,l)=>s+l.subtotal,0) !== lines.reduce((s,l)=>s+l.subtotal,0)) fail();
  return out;
}

type Tier = {
  id:string; productId:string; sku:string|null; shopifySku:string|null; shopifyVariantId:string|null;
  variantKey:string; price:number; status:string; weightGrams:number|null; unit:string;
  product:{name:string;status:string;sku?:string;vendor?:SupplierConsignmentVendor};
};
export function validatedTier(p: Part, tiers: Tier[]) {
  const hits = tiers.filter(t => t.shopifyVariantId === p.id || t.shopifySku === p.sku || t.sku === p.sku);
  const t = hits[0];
  if (hits.length !== 1 || !t.id || t.status !== 'active' || t.product.status !== 'active' ||
      t.shopifyVariantId !== p.id || (t.shopifySku || t.sku) !== p.sku ||
      (madeFresh(p) && t.product.sku !== p.sku) || t.price !== p.retail || (p.grams !== null && t.weightGrams !== p.grams)) fail();
  return t;
}
export function readyPlaydates(ids: string[], rows: LiveBundle[], tiers: Tier[]) {
  return ids.filter(id => {
    try {
      const spec = verify(id,rows);
      return new Set(spec.parts.map(p=>validatedTier(p,tiers).id)).size === 3;
    } catch { return false; }
  });
}
export function partLookup(ids:string[]) {
  const parts = ids.flatMap(id=>specs.get(id)?.parts ?? []);
  const skus = [...new Set(parts.map(p=>p.sku))];
  return { OR: [
    {shopifyVariantId:{in:[...new Set(parts.map(p=>p.id))]}},
    {shopifySku:{in:skus}}, {sku:{in:skus}},
  ] };
}

export function asOrderItems(lines: Planned[], tiers: Tier[]) {
  return lines.map(({item,component,unitPrice,subtotal}) => {
    const matches = tiers.filter(t=>t.shopifyVariantId===item.variantId && t.status==='active');
    if (!component && matches.length !== 1) throw new Error('SHOP_VARIANT_NOT_LINKED:'+item.title);
    const tier = component ? validatedTier(component, tiers) : matches[0];
    return {
      variantKey: component ? tier.id : tier.variantKey || tier.sku || null,
      productId: tier.productId, productName: tier.product.name,
      sku: component?.sku ?? (tier.sku || tier.shopifySku || 'SHOPIFY-'+item.variantId),
      quantity: item.quantity, unitPrice, subtotal, weightGrams: tier.weightGrams, unit: tier.unit,
      ...(component ? supplierConsignmentSnapshot(tier.product.vendor) : {}),
    };
  });
}
export function playdateNote(items: LineShopCartItem[]) {
  return items.filter(i=>isPlaydate(i.variantId)).map(i=>{
    const s = specs.get(i.variantId)!;
    const p = s.parts.find(madeFresh);
    const prep = p ? '｜現做 ' + cutlets.get(p.sku) + ' ' + i.quantity + ' 包（' +
      i.quantity * 2 + ' 片，共 ' + i.quantity * 50 + 'g）' : '';
    return '組合｜'+s.title+' × '+i.quantity+'（每組 NT$'+s.price+'） '+s.parts.map(p=>p.sku).join(' / ') + prep;
  });
}
