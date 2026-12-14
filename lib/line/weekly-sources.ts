import { planWeeklyOffers, type OfferInput } from './weekly-plan';

// Internal only. Supply server snapshots from one TWD shop, never form input.
// Only ProductPriceTier.cost is a pack cost. SKU is not an identity.
type Amount = string | number | null;
type Variant = {
  legacyResourceId: string; title: string; price: string;
  availableForSale: boolean; inventoryQuantity: number;
  product: { legacyResourceId: string; title: string; vendor: string; productType: string;
    status: string; onlineStoreUrl: string | null };
  barcodes: { nodes: { value: string }[] };
  inventoryItem: { tracked: boolean; unitCost: { amount: string; currencyCode: string } | null };
};
type Tier = {
  variantId: string; status: string; productStatus: string; cost: Amount; price: Amount;
  unit: string; unitQty: number; weightGrams: number | null; policy: string; pooled: boolean;
};
type Terms = {
  variantId: string; productId: string; reference: string; validFrom: number; validUntil: number;
  currency: string; cost: Amount; floor: Amount; floorRequired: boolean;
  productTitle: string; variantTitle: string; barcode: string | null;
  unit: string; unitQty: number; weightGrams: number | null;
  stockVerified: boolean; packCostVerified: boolean; discountApproved: boolean; poolVerified: boolean;
  // Verified cost allocation per sold pack at the proposed price, excluding product cost.
  expenses: { payment: Amount; shipping: Amount; packing: Amount;
    commission: Amount; other: Amount } | null;
};
export type WeeklySources = {
  currency: string; variants: readonly Variant[]; tiers: readonly Tier[]; terms: readonly Terms[];
  sales: readonly { product_id: string; product_variant_id: string; net_items_sold: string }[];
  salesComplete: boolean; previous: { startsAt: number; productIds: readonly string[] } | null;
  campaigns: { startsAt: number; checked: boolean; excludedProducts: readonly string[];
    excludedVariants: readonly string[]; fivePackProducts: readonly string[] } | null;
};

function cents(raw: Amount): number | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2})0*)?$/.exec(String(raw));
  if (!match) return null;
  const n = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(n) ? n : null;
}

const week = 604800000;
const id = (v: string) => typeof v === 'string' && /^[1-9]\d*$/.test(v);

export function auditWeeklySources(s: WeeklySources, startsAt: number, now: number) {
  const prior = s.previous;
  const previous = prior && prior.startsAt === startsAt - week && prior.productIds.every(id)
    && new Set(prior.productIds).size === prior.productIds.length ? prior.productIds : null;
  const campaign = s.campaigns;
  const campaignReady = campaign?.checked === true && campaign.startsAt === startsAt &&
    [campaign.excludedProducts, campaign.excludedVariants, campaign.fivePackProducts]
      .every(list => Array.isArray(list) && list.every(id));
  const audit = s.variants.map(v => {
    const variantId = v.legacyResourceId;
    const productId = v.product.legacyResourceId;
    const tiers = s.tiers.filter(t => t.variantId === variantId);
    const terms = s.terms.filter(q => q.variantId === variantId);
    const tier = tiers.length === 1 ? tiers[0] : null;
    const quote = terms.length === 1 ? terms[0] : null;
    const reasons: string[] = [];
    if (!id(productId) || !id(variantId)) reasons.push('識別碼異常');
    if (!tier) reasons.push(tiers.length ? 'HQ 重複' : 'HQ 缺漏');
    else if (tier.status !== 'active' || tier.productStatus !== 'active') reasons.push('HQ 未啟用');
    const price = cents(v.price);
    const cost = cents(v.inventoryItem.unitCost?.amount ?? null);
    const hqCost = cents(tier?.cost ?? null);
    if (s.currency !== 'TWD' || v.inventoryItem.unitCost?.currencyCode !== 'TWD' ||
        !price || cents(tier?.price ?? null) !== price) reasons.push('幣別或售價待核');
    if (!cost || !hqCost) reasons.push('單包成本缺漏');
    else if (cost !== hqCost) reasons.push('成本衝突');
    const suisa = /suisa|蘇依沙/i.test(v.product.vendor + ' ' + v.product.title);
    const codes = v.barcodes.nodes;
    const barcode = codes[0]?.value ?? null;
    if (codes.length > 1 || (suisa && !/^\d{13}$/.test(barcode ?? '')) ||
        (barcode !== null && (!barcode.trim() || s.variants.some(other =>
          other !== v && other.barcodes.nodes.some(c => c.value === barcode))))) reasons.push('條碼待核');
    if (!quote || !quote.reference?.trim() || quote.currency !== 'TWD' ||
        !Number.isSafeInteger(quote.validFrom) || !Number.isSafeInteger(quote.validUntil) ||
        quote.validFrom > now || quote.validUntil < startsAt + week ||
        quote.discountApproved !== true) reasons.push('報價或折扣授權待核');
    if (quote) {
      if (quote.productId !== productId || quote.productTitle !== v.product.title ||
          quote.variantTitle !== v.title || quote.barcode !== barcode ||
          !tier?.unit?.trim() || quote.unit !== tier.unit || !Number.isSafeInteger(tier.unitQty) ||
          tier.unitQty < 1 || quote.unitQty !== tier.unitQty || quote.weightGrams !== tier.weightGrams ||
          (tier.weightGrams !== null && (!Number.isSafeInteger(tier.weightGrams) || tier.weightGrams <= 0)) ||
          quote.packCostVerified !== true) reasons.push('規格或組合待核');
      if (!cost || cents(quote.cost) !== cost) reasons.push('報價成本待核');
    }
    if (quote?.stockVerified !== true) reasons.push('庫存待核');
    if (tier && (tier.policy !== 'variant' || tier.pooled !== false) && quote?.poolVerified !== true)
      reasons.push('共庫待核');
    if (!campaignReady) reasons.push('活動範圍待核');
    if (campaign?.excludedProducts.includes(productId) || campaign?.excludedVariants.includes(variantId))
      reasons.push('其他活動排除');
    const sales = s.sales.filter(r => r.product_variant_id === variantId);
    const netSales = sales.length ? Number(sales[0].net_items_sold) : 0;
    if (s.salesComplete !== true || sales.length > 1 || sales.some(r =>
      r.product_id !== productId || !/^-?\d+$/.test(r.net_items_sold)) ||
      !Number.isSafeInteger(netSales)) reasons.push('銷量待核');
    const floorRequired = suisa || quote?.floorRequired !== false || quote.floor !== null;
    const floor = cents(quote?.floor ?? null);
    const row: OfferInput = {
      variantId, productId, category: v.product.productType?.trim() ?? '', price: price ?? 0,
      cost, hqMatches: tiers.length, netSales, floorRequired, floor,
      active: v.product.status === 'ACTIVE' && Boolean(v.product.onlineStoreUrl) &&
        v.availableForSale === true && v.inventoryItem.tracked === true,
      stock: v.inventoryQuantity, fivePack: campaign?.fivePackProducts.includes(productId) !== false,
      termsVerified: reasons.length === 0, costVerified: !!cost && cost === hqCost &&
        cents(quote?.cost ?? null) === cost && quote?.packCostVerified === true,
      blocked: reasons.length > 0,
    };
    return { row, reasons, expenses: quote?.expenses };
  });
  const plan = planWeeklyOffers(audit.map(a => a.row), previous, startsAt, now);
  if (!plan) return null;
  const excluded = plan.excluded.map(e => {
    const details = audit.filter(a => a.row.variantId === e.variantId).flatMap(a => a.reasons);
    return { variantId: e.variantId, reasons: [...new Set([...details, ...e.reasons])] };
  });
  const economics = audit.flatMap(({ row, expenses }) => {
    if (!plan.eligibleVariantIds.includes(row.variantId) || !row.cost) return [];
    const spread = Math.floor(row.price * 9 / 10) - row.cost;
    const parts = expenses && [expenses.payment, expenses.shipping, expenses.packing,
      expenses.commission, expenses.other].map(cents);
    const sum = parts?.reduce<number>((n, x) => n + (x ?? NaN), 0);
    const variableCost = sum != null && Number.isSafeInteger(sum + row.cost) ? sum + row.cost : null;
    return [{ variantId: row.variantId, spread, variableCost,
      contribution: variableCost === null ? null : spread + row.cost - variableCost }];
  });
  return { ...plan, excluded, economics };
}
