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

function normalizeCounterSearch(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?:兩|两|二|双)片/g, '雙片')
    .replace(/(\d+)\s*(?:公克|克|g)(?![a-z])/g, '$1g')
    .replace(/[◈｜|・·（）()，,、]+/g, ' ')
    .trim();
}

export function filterCounterItems(
  items: CounterCatalogItem[],
  query: string,
  category: string | 'all',
) {
  const terms = normalizeCounterSearch(query).split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    if (terms.length === 0) return true;
    const searchable = normalizeCounterSearch(`${item.name} ${item.specLabel ?? ''}`);
    return terms.every((term) => searchable.includes(term));
  });
}
