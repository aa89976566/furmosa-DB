import { expandProductFlavorSearchAliases } from '@/lib/products/flavor-search-aliases';

export type CounterCatalogItem = {
  key: string;
  productId: string;
  tierId: string;
  name: string;
  specLabel: string | null;
  category: string;
  categoryLabel: string;
  unitPrice: number;
  stock: number;
  imageUrl: string | null;
  unit: string;
  searchFields?: string[];
  searchSku?: string;
  searchSkuKind?: 'tier' | 'product';
};

export function hasSellableCounterStock(stock: number): boolean {
  return Number.isFinite(stock) && stock > 0;
}

export function resolveCounterSellStock(args: {
  listedTierId: string;
  isDefaultTier: boolean;
  exactStock: number | undefined;
  legacyStock: number | undefined;
  legacyTierId: string;
}): { stock: number; sellTierId: string } {
  if (args.exactStock != null) {
    return { stock: args.exactStock, sellTierId: args.listedTierId };
  }
  if (args.isDefaultTier && args.legacyStock != null) {
    return { stock: args.legacyStock, sellTierId: args.legacyTierId };
  }
  return { stock: 0, sellTierId: args.listedTierId };
}

/** 僅標示收銀畫面使用未分規格庫存、暫按預設價階計價；不改成交規格或價格。 */
export function counterStockDisplaySpec(args: {
  specLabel: string | null;
  listedTierId: string;
  sellTierId: string;
  legacyTierId: string;
}): string | null {
  if (args.listedTierId !== args.legacyTierId && args.sellTierId === args.legacyTierId) {
    return args.specLabel ? `未分規格 · 暫按 ${args.specLabel} 計價` : '未分規格 · 暫按預設價計價';
  }
  return args.specLabel;
}

function normalizeCounterSearch(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?:兩|两|二|双)片/g, '雙片')
    .replace(/(\d+)\s*(?:公克|克|g)(?![a-z])/g, '$1g')
    .replace(/[◈｜|・·（）()，,、]+/g, ' ')
    .trim();
}

/** 僅在店家庫存已精確綁定且規格有效時附上該規格的搜尋資訊。 */
export function counterSearchMetadata(args: {
  productName: string;
  productSku: string;
  productCode: string;
  productSourceSku?: string | null;
  soldTierId: string;
  specLabel: string | null;
  tier: { id: string; status: string; sku: string | null; shopifySku: string | null; variantName: string | null } | null;
}): { specLabel: string | null; searchFields: string[]; searchSku: string; searchSkuKind: 'tier' | 'product' } {
  const exactTier = args.tier && args.tier.id === args.soldTierId && args.tier.status === 'active' ? args.tier : null;
  const rawVariant = exactTier?.variantName?.trim();
  const variant = rawVariant && rawVariant.toLowerCase() !== 'default title' ? rawVariant : null;
  const spec = args.specLabel;
  const variantAlreadyShown = variant && normalizeCounterSearch(`${args.productName} ${spec ?? ''}`).includes(normalizeCounterSearch(variant));
  const specLabel = variant && !variantAlreadyShown
    ? spec && normalizeCounterSearch(variant).includes(normalizeCounterSearch(spec))
      ? variant
      : [variant, spec].filter(Boolean).join(' · ')
    : spec;
  const fields = [args.productSku, args.productCode, args.productSourceSku, exactTier?.sku, exactTier?.shopifySku, variant];
  const tierSku = exactTier?.sku?.trim() || exactTier?.shopifySku?.trim();
  return { specLabel, searchFields: [...new Set(fields.flatMap(field => field?.trim() ? [field.trim()] : []))],
    searchSku: tierSku || args.productSku.trim(), searchSkuKind: tierSku ? 'tier' : 'product' };
}

export function filterCounterItems(
  items: CounterCatalogItem[],
  query: string,
  category: string | 'all',
) {
  const terms = normalizeCounterSearch(query).split(/\s+/).filter(Boolean).map(expandProductFlavorSearchAliases);
  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (terms.length === 0) return true;
    const searchable = normalizeCounterSearch([item.name, item.specLabel ?? '', ...(item.searchFields ?? [])].join(' '));
    return terms.every((alternatives) => alternatives.some((term) => searchable.includes(term)));
  });
}
