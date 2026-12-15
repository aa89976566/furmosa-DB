// Private handoff to the legacy whole-NT$ calculator. Never use a LINE label,
// entry point, displayed price or previous draft to establish rule membership.
// Only a trusted server loader may attest to a complete, current rule snapshot.
export type CartLine = {productId:string;variantId:string;quantity:number;price:number;category?:string};
export type Fact = {
  productId:string;variantId:string;priceMinor:number;available:number;
  fivePack:boolean;weekly:boolean;verified:boolean;
};
export type Rule = {
  id:string;revision:string;verified:boolean;complete:boolean;compatible:boolean;
  currency:string;startsAt:number;endsAt:number;minimum:number;percent:number;
  variants:readonly Fact[];
};
export type PricingLine = Omit<CartLine,'category'> & {category:'all'|'five_pack'};
export type Decision =
  | {kind:'hold'}
  | {kind:'weekly-review';eligibleQuantity:number}
  | {kind:'ready';eligibleQuantity:number;items:PricingLine[]};

const id=(s:string)=>typeof s==='string' && /^[1-9]\d{0,19}$/.test(s);
const valid=(s:string)=>typeof s==='string' && !!s.trim() && s.trim()===s;

// Input catalog prices are in minor units. #769 accepts whole TWD only.
// Return freshly built pricing lines, never replace the original cart or route.
// Call again with a fresh rule and catalog before confirmation and order creation.
export function prepareFivePackPricing(
  lines:readonly CartLine[],rule:Rule|null,expected:{id:string;revision:string},now:number,
):Decision {
  const hold={kind:'hold'} as const;
  if (!Array.isArray(lines) || !lines.length || !rule || !Array.isArray(rule.variants) ||
      !valid(expected?.id) || !valid(expected?.revision) ||
      rule.id!==expected.id || rule.revision!==expected.revision ||
      rule.verified!==true || rule.complete!==true || rule.compatible!==true ||
      rule.currency!=='TWD' || rule.minimum!==5 || rule.percent!==10 ||
      ![now,rule.startsAt,rule.endsAt].every(Number.isSafeInteger) ||
      now<rule.startsAt || now>=rule.endsAt) return hold;

  const catalog=new Map<string,Fact>();
  for (const row of rule.variants) {
    if (!row || !id(row.variantId) || !id(row.productId) || catalog.has(row.variantId)) return hold;
    catalog.set(row.variantId,row);
  }
  const seen=new Set<string>(),items:PricingLine[]=[];
  let eligibleQuantity=0,totalMinor=0,weekly=false;
  for (const line of lines) {
    if (!line || !id(line.variantId) || seen.has(line.variantId) ||
        !Number.isSafeInteger(line.quantity) || line.quantity<=0) return hold;
    seen.add(line.variantId);
    const fact=catalog.get(line.variantId);
    if (!fact || fact.productId!==line.productId || fact.verified!==true ||
        typeof fact.fivePack!=='boolean' || typeof fact.weekly!=='boolean' ||
        (fact.weekly && fact.fivePack) || !Number.isSafeInteger(fact.available) ||
        line.quantity>fact.available || !Number.isSafeInteger(fact.priceMinor) ||
        fact.priceMinor<=0 || fact.priceMinor%100 || fact.priceMinor/100!==line.price ||
        (line.category==='five_pack' && !fact.fivePack) ||
        (line.category==='weekly' && !(fact.weekly || fact.fivePack))) return hold;
    totalMinor+=fact.priceMinor*line.quantity;
    if (!Number.isSafeInteger(totalMinor)) return hold;
    if (fact.weekly) { weekly=true; continue; }
    if (fact.fivePack) eligibleQuantity+=line.quantity;
    items.push({productId:fact.productId,variantId:fact.variantId,quantity:line.quantity,
      price:fact.priceMinor/100,category:fact.fivePack?'five_pack':'all'});
  }
  // Do not bill part of a mixed cart or replace a missing weekly deal with
  // a regular-price line. The weekly engine must verify its own approval first.
  return weekly ? {kind:'weekly-review',eligibleQuantity} : {kind:'ready',eligibleQuantity,items};
}

