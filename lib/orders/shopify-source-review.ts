import { intakeSummary, record, sourceFulfillmentLines, string, type Snapshot } from '../shopify/intake-policy';
import { toTierCatalog } from '../shopify/match-line-item';
import { matchShopifyLineToTier } from '../shopify/match-product-tier';
import { effectiveProductTemperature } from '../products/effective-temperature';
import { snapshotView } from '../shopify/snapshot-view';
import { deliveryDefaults } from './review-defaults';
import { reviewDraft, type ReviewProduct } from './review-policy';
import { moneyToCents, multiplySafe } from './promotion-resolver';
import type { OmsIssue } from './oms';

export const SOURCE_REVIEW_VERSION = 'shopify-source-v1';

/** Keep Shopify product lines authoritative while allowing HQ to correct fulfillment fields. */
export function mergeShopifyFulfillmentDraft(
  source: ReturnType<typeof shopifySourceDraft>,
  override: ReturnType<typeof reviewDraft>,
  options: { preferSourceMethod?: boolean } = {},
) {
  // Inbox quick-approval must follow an explicit current Shopify delivery method.
  // This prevents an old saved 7-11 draft from blocking a later宅配 order.
  const method = options.preferSourceMethod && source.method ? source.method : override.method || source.method ||
    (override.storeName || override.storeId || source.storeName || source.storeId ? 'convenience' : '');
  const sourceMethod = source.method || (source.storeName || source.storeId ? 'convenience' : '');
  const sameMethod = method === sourceMethod || !sourceMethod;
  // A store from the source order only applies to the same pickup method and store.
  const storeName = method === 'convenience' ? override.storeName || (sameMethod ? source.storeName : '') : '';
  const storeId = method === 'convenience'
    ? override.storeId || (sameMethod && storeName === source.storeName ? source.storeId : '')
    : '';
  const temperature = override.temperature || source.temperature;
  const lines = source.lines.map(line => ({
    ...line,
    temperature: line.temperature || temperature,
  }));
  return reviewDraft({
    ...source,
    lines,
    method,
    temperature,
    recipient: override.recipient || source.recipient,
    phone: override.phone || source.phone,
    address: override.address || (sameMethod ? source.address : ''),
    storeId,
    storeName,
    duplicateConfirmed: override.duplicateConfirmed,
  });
}

/** Source fields are reconstructed on the server; submitted HQ overrides are never authoritative. */
export function shopifySourceDraft(snapshot: Snapshot, products: ReviewProduct[] = [], duplicateConfirmed = false) {
  const view = snapshotView(snapshot)!;
  const delivery = deliveryDefaults(snapshot);
  const rows = sourceFulfillmentLines(snapshot);
  const lines = rows.map(row => {
    const decision = matchShopifyLineToTier({ variant_id: row.variant_id, sku: string(row.sku), title: string(row.title), variant_title: string(row.variant_title) }, toTierCatalog(products));
    const product = decision.outcome === 'match' ? products.find(entry => entry.id === decision.productId) : undefined;
    return {
      productId: product?.status === 'active' ? product.id : '',
      temperature: delivery.temperature || effectiveProductTemperature(product),
    };
  });
  const lineTemperatures = [...new Set(lines.map(line => line.temperature).filter(Boolean))];
  const temperature = delivery.temperature || (lineTemperatures.length === 1 ? lineTemperatures[0]! : '');
  return reviewDraft({
    ...delivery,
    temperature,
    recipient: view.recipient,
    phone: view.phone,
    address: view.address,
    duplicateConfirmed,
    lines,
  });
}

export function shopifyShippingLabel(snapshot: Snapshot) {
  return (Array.isArray(snapshot.order.shipping_lines) ? snapshot.order.shipping_lines.map(record) : [])
    .map(row => string(row.title) || string(row.code)).filter(Boolean).join('、');
}

/** Reviewing a Shopify order does not require an HQ stock identity or an invented temperature. */
export function checkShopifySource(snapshot: Snapshot, duplicate: boolean, duplicateConfirmed: boolean, fulfillmentDraft?: ReturnType<typeof reviewDraft>): OmsIssue[] {
  const issues = intakeSummary(snapshot).issues.slice(1).filter(i => i.code !== 'SKU_MISSING');
  const add = (code: OmsIssue['code'], message: string) => issues.push({ code, severity: 'blocking', message });
  const sourceDraft = shopifySourceDraft(snapshot);
  const draft = fulfillmentDraft ? mergeShopifyFulfillmentDraft(sourceDraft, fulfillmentDraft) : sourceDraft;
  const rows = sourceFulfillmentLines(snapshot);
  rows.forEach((row, index) => {
    const quantity = row.quantity;
    const cents = moneyToCents(row.price);
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647) {
      add('ORDER_CHANGED', `第 ${index + 1} 項數量無效，請在 Shopify 修正`);
    } else if (cents === null || multiplySafe(cents, quantity) === null) {
      add('ORDER_CHANGED', `第 ${index + 1} 項金額無效，請在 Shopify 修正`);
    }
    if (!string(row.title)) add('ORDER_CHANGED', `第 ${index + 1} 項缺少商品名稱，請在 Shopify 修正`);
  });
  if (snapshot.order.fulfillment_status && snapshot.order.fulfillment_status !== 'unfulfilled') {
    add('ORDER_CHANGED', 'Shopify 已有履約狀態，請先核對既有出貨，避免重複寄送');
  }
  if (rows.some(row => row.requires_shipping !== false)) {
    if (!draft.recipient) add('RECIPIENT_MISSING', 'Shopify 缺少收件人，請在來源訂單補齊');
    if (!/^\+?[\d ()-]{8,25}$/.test(draft.phone)) add('PHONE_MISSING', 'Shopify 缺少有效收件電話，請在來源訂單補齊');
    if (!draft.address) add('ADDRESS_MISSING', 'Shopify 缺少收件地址，請在來源訂單補齊');
    if (!['home', 'convenience'].includes(draft.method)) add('SHIPPING_METHOD_UNKNOWN', '請確認配送方式');
    if (draft.method === 'convenience' && !draft.storeName) add('PICKUP_STORE_MISSING', '7-11 需要門市名稱');
  }
  if (duplicate && !duplicateConfirmed) add('POSSIBLE_DUPLICATE', '相同聯絡資料及金額有近期訂單，請確認不是重複下單');
  return issues;
}
