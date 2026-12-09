import { record, sourceFulfillmentLines, string, type Snapshot } from '@/lib/shopify/intake-policy';
import { snapshotView } from '@/lib/shopify/snapshot-view';
import { toTierCatalog, type MatchableTierShape } from '@/lib/shopify/match-line-item';
import { foldSku, matchShopifyLineToTier } from '@/lib/shopify/match-product-tier';
import { effectiveProductTemperature } from '@/lib/products/effective-temperature';
import { reviewDraft, type ReviewDraft } from './review-policy';

type MappingProduct = {
  id: string;
  name: string;
  sku: string;
  sourceSku: string | null;
  defaultTemperature: string | null;
  priceTiers?: MatchableTierShape[];
};

export type ReviewLineMappingKind = 'auto' | 'saved' | 'conflict' | 'select';

/** Display-only line props for the review form. Not part of ReviewDraft. */
export type ReviewLineDisplay = {
  title: string;
  quantityLabel: string;
  mappingKind: ReviewLineMappingKind;
  conflictMessage: string;
};

const MAX_SOURCE_QUANTITY = 2147483647;

const containsAny = (value: string, words: string[]) => words.some(word => value.includes(word));

const embeddedPickupPattern = /(?:^|\s)(\d{6})\s+([^\s()]{1,40}門市)(?:\s*\([^)]*\))?(?=\s|$)/;

function embeddedPickup(snapshot: Snapshot) {
  const shipping = record(snapshot.order.shipping_address);
  const candidates = ['company', 'address1', 'address2']
    .map(key => string(shipping[key]))
    .filter(Boolean);
  for (const candidate of candidates) {
    const match = candidate.match(embeddedPickupPattern);
    if (match) return { storeId: match[1] ?? '', storeName: match[2]?.trim() ?? '' };
  }
  return { storeId: '', storeName: '' };
}

function fulfillmentAddress(address: string, method: string) {
  if (method !== 'convenience') return address;
  return address.replace(embeddedPickupPattern, ' ').replace(/\s+/g, ' ').trim();
}

export function sourceQuantityLabel(quantity: unknown): string {
  const valid = typeof quantity === 'number'
    && Number.isSafeInteger(quantity)
    && quantity > 0
    && quantity <= MAX_SOURCE_QUANTITY;
  return valid ? `×${quantity}` : '數量待確認';
}

/** Trim and case-fold only. FD-01 does not match FD01. Empty SKU matches nothing. */
export function skuMatchingProducts<T extends { id: string; sku: string; sourceSku: string | null }>(
  sku: string,
  products: T[],
): T[] {
  const folded = foldSku(sku);
  if (!folded) return [];
  const seen = new Set<string>();
  return products.filter(product => {
    if (foldSku(product.sku) !== folded && foldSku(product.sourceSku) !== folded) return false;
    if (seen.has(product.id)) return false;
    seen.add(product.id);
    return true;
  });
}

function sourceLineRows(snapshot: Snapshot) {
  return sourceFulfillmentLines(snapshot);
}

/** Same tier matcher as order sync. Canonical SKU is primary; controlled title aliases are legacy-only compatibility. */
function autoMatchProduct(row: Record<string, unknown>, products: MappingProduct[]): MappingProduct | null {
  const decision = matchShopifyLineToTier({
    variant_id: row.variant_id,
    sku: string(row.sku),
    title: string(row.title),
  }, toTierCatalog(products));
  if (decision.outcome !== 'match') return null;
  return products.find((product) => product.id === decision.productId) ?? null;
}

function lineMapping(
  savedProductId: string,
  matchedProductId: string,
): Pick<ReviewLineDisplay, 'mappingKind' | 'conflictMessage'> {
  if (savedProductId) {
    if (matchedProductId === savedProductId) {
      return { mappingKind: 'saved', conflictMessage: '' };
    }
    return {
      mappingKind: 'conflict',
      conflictMessage: matchedProductId
        ? '已保存對應與目前 Shopify 商品識別出的 HQ 商品不同，請確認後再選擇。'
        : '目前 Shopify 商品無法唯一對應 HQ 商品，請確認已保存對應是否正確。',
    };
  }
  if (matchedProductId) return { mappingKind: 'auto', conflictMessage: '' };
  return { mappingKind: 'select', conflictMessage: '' };
}

export function reviewLineDisplays(
  snapshot: Snapshot,
  products: MappingProduct[],
  draft: ReviewDraft,
  saved: ReviewDraft | null,
): ReviewLineDisplay[] {
  const rows = sourceLineRows(snapshot);
  return draft.lines.map((_, index) => {
    const row = rows[index] ?? {};
    const matchedProductId = autoMatchProduct(row, products)?.id ?? '';
    return {
      title: string(row.title) || '未命名商品',
      quantityLabel: sourceQuantityLabel(row.quantity),
      ...lineMapping(string(saved?.lines[index]?.productId), matchedProductId),
    };
  });
}

export function deliveryDefaults(snapshot: Snapshot) {
  const lines = Array.isArray(snapshot.order.shipping_lines)
    ? snapshot.order.shipping_lines.map(record) : [];
  const shippingText = lines.map(line => `${string(line.code)} ${string(line.title)}`.toLowerCase()).join(' ')
    .replace(/[‐‑‒–—−﹣－]/g, '-');
  const method = containsAny(shippingText, ['7-11', '711', 'seven', 'unimart', '超商', '門市'])
    ? 'convenience' : containsAny(shippingText, ['black cat', 'blackcat', 't-cat', '黑貓', '宅配', 'home'])
      ? 'home' : '';
  const temperature = containsAny(shippingText, ['冷凍', 'frozen', 'freeze'])
    ? 'frozen' : containsAny(shippingText, ['冷藏', 'chilled', 'refrigerated'])
      ? 'chilled' : containsAny(shippingText, ['常溫', 'ambient', 'room temperature'])
        ? 'ambient' : '';

  const attributes = new Map<string, string>();
  if (Array.isArray(snapshot.order.note_attributes)) {
    for (const raw of snapshot.order.note_attributes) {
      const item = record(raw);
      attributes.set(string(item.name).toLowerCase(), string(item.value));
    }
  }
  const first = (keys: string[]) => keys.map(key => attributes.get(key)).find(Boolean) ?? '';
  const embedded = embeddedPickup(snapshot);
  const storeId = first(['取貨門市店號', '門市店號', 'cvs_store_id']) || embedded.storeId;
  const storeName = first(['取貨門市名稱', '門市名稱', 'cvs_store_name']) || embedded.storeName;
  // A store identifier embedded in Shopify's delivery address is stronger than a
  // generic label such as「宅配寄送」, which some 7-11 C2C orders carry.
  const methodFromAddress = embedded.storeId || embedded.storeName ? 'convenience' : '';
  return {
    method: method === 'convenience' ? 'convenience' : methodFromAddress || method || (storeId || storeName ? 'convenience' : ''),
    temperature,
    storeId,
    storeName,
  };
}

export function defaultReviewDraft(snapshot: Snapshot, products: MappingProduct[]): ReviewDraft {
  const view = snapshotView(snapshot)!;
  const rows = sourceLineRows(snapshot);
  const lines = rows.map(row => {
    const product = autoMatchProduct(row, products);
    return { productId: product?.id ?? '', temperature: effectiveProductTemperature(product) };
  });
  const delivery = deliveryDefaults(snapshot);
  const productTemperatures = new Set(lines.map(line => line.temperature).filter(Boolean));
  const temperature = delivery.temperature || (productTemperatures.size === 1 ? [...productTemperatures][0]! : '');
  return reviewDraft({
    lines,
    method: delivery.method,
    temperature,
    recipient: view.recipient,
    phone: view.phone,
    address: fulfillmentAddress(view.address, delivery.method),
    storeId: delivery.storeId,
    storeName: delivery.storeName,
  });
}

/** Fill only empty fields in an unconfirmed saved draft. Nothing is persisted here. */
export function fillReviewDraftBlanks(saved: ReviewDraft, suggested: ReviewDraft) {
  let applied = false;
  const pick = (current: string, fallback: string) => {
    if (current.trim() || !fallback.trim()) return current;
    applied = true;
    return fallback;
  };
  const lines = saved.lines.map((line, index) => {
    const fallback = suggested.lines[index];
    if (!fallback) return line;
    return {
      productId: pick(line.productId, fallback.productId),
      temperature: pick(line.temperature, fallback.temperature),
    };
  });
  const method = pick(saved.method, suggested.method);
  const sourceAddress = pick(saved.address, suggested.address);
  const address = fulfillmentAddress(sourceAddress, method);
  if (address !== sourceAddress) applied = true;
  const draft = {
    ...saved,
    lines,
    method,
    temperature: pick(saved.temperature, suggested.temperature),
    recipient: pick(saved.recipient, suggested.recipient),
    phone: pick(saved.phone, suggested.phone),
    address,
    storeId: pick(saved.storeId, suggested.storeId),
    storeName: pick(saved.storeName, suggested.storeName),
  };
  return { applied, draft };
}
