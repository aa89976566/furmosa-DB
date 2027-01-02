import { record, sourceFulfillmentLines } from '../shopify/intake-policy';
import type { OmsIssue } from './oms';

// The existing OMS writes one delivery address and carrier for a whole order and
// marks the entire order shipped when that shipment is shipped. Until group-level
// fulfillment/address and status are supported, never put Cat's Home into that queue.
const CATSHOME_DIRECT_VARIANTS = new Set(['68622234321273', '68622234354041']);
const CATSHOME_HQ_PRODUCT_ID = '3dfdef78-57e2-4753-9fb4-645393800c2d';

/** The direct-supplier product can be listed in HQ, but new customer or store orders must use the website. */
export function assertCatshomeWebsiteCheckout(items: ReadonlyArray<{ productId: string }>) {
  if (items.some(item => item.productId === CATSHOME_HQ_PRODUCT_ID)) {
    throw new Error('此商品由貓的娘家廠商直寄，請引導顧客至官網結帳；不可建立 HQ 一般出貨單。');
  }
}

export function catshomeDirectReviewIssue(snapshot: unknown, items: ReadonlyArray<{ productId: string }> = []): OmsIssue | null {
  const rows = sourceFulfillmentLines({ schemaVersion: 1, order: record(record(snapshot).order) });
  const targetRows = rows.filter(row => CATSHOME_DIRECT_VARIANTS.has(String(row.variant_id ?? '')));
  // Fallback for older snapshots whose IDs were not captured but the mapped
  // HQ product identity is known. Never infer identity from display titles.
  const mappedDirect = items.some(item => item.productId === CATSHOME_HQ_PRODUCT_ID);
  if (!targetRows.length && !mappedDirect) return null;
  const mixed = (targetRows.length > 0 && rows.length > targetRows.length)
    || (mappedDirect && items.some(item => item.productId !== CATSHOME_HQ_PRODUCT_ID));
  return {
    code: 'VENDOR_DIRECT_REVIEW_REQUIRED',
    severity: 'blocking',
    message: mixed
      ? '貓的娘家廠商直寄混單：請人工核對 Shopify 各配送分組及本島宅配地址，貓砂與其他品項分流處理。不可合併建立 HQ 一般出貨單或沿用超商、黑貓。'
      : '貓的娘家廠商直寄：款項入帳後人工核對 Shopify 本島宅配地址，由廠商直寄免運；不可建立 HQ 一般出貨單或倉庫揀貨。',
  };
}

/** Existing shipment records can pre-date the review guard; do not allow whole-order mutations or warehouse printouts. */
export function catshomeShipmentHold(order: {
  source?: string | null; omsStatus?: string | null; externalStore?: string | null; externalOrderId?: string | null;
  shopifySnapshot?: unknown; items?: ReadonlyArray<{ productId: string }>;
} | null | undefined, shipmentItems: ReadonlyArray<{ productId: string }> = []): string | null {
  const shopifySource = Boolean(order && (order.source === 'shopify' || order.omsStatus || (order.externalStore && order.externalOrderId)));
  const items = [...(order?.items ?? []), ...shipmentItems];
  const issue = catshomeDirectReviewIssue(shopifySource ? order?.shopifySnapshot : null, items);
  if (!issue) return null;
  // A mapped direct line remains a warehouse hold without any Shopify order
  // (manual, merchant restock, or orphan shipment). Never infer from titles.
  const reason = shopifySource ? issue.message
    : `貓的娘家廠商直寄${items.some(item => item.productId !== CATSHOME_HQ_PRODUCT_ID) ? '混單' : ''}：缺少已核實的 Shopify 配送分組；新訂單請引導顧客至官網結帳，不得以手動或寄賣貨件出貨。`;
  return `廠商直寄待分流｜${reason} 此既有出貨單不得列印揀貨單或變更狀態（包括取消），避免同步整張訂單。`;
}


type ManualReviewLine = {
  sourceLineId: string | null;
  variantId: string | null;
  label: string;
  quantity: number | null;
};

function positiveId(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : null;
}

/**
 * A read-only source-line checklist, never a shipping plan. The order snapshot
 * does not contain per-fulfillment-order destination, remaining quantity or
 * authorization; even a complete checklist must never enable a shipment.
 */
export function catshomeManualReviewSummary(snapshot: unknown, existingDirectIssue = false) {
  const raw = record(snapshot);
  const order = record(raw.order);
  const rows = raw.schemaVersion === 1 && Array.isArray(order.line_items)
    ? sourceFulfillmentLines({ schemaVersion: 1, order })
    : [];
  const hasDirect = rows.some(row => CATSHOME_DIRECT_VARIANTS.has(positiveId(row.variant_id) ?? ''));
  if (!hasDirect && !existingDirectIssue) return null;

  const direct: ManualReviewLine[] = [];
  const other: ManualReviewLine[] = [];
  const unresolved: ManualReviewLine[] = [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const id = positiveId(row.id);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  for (const row of rows) {
    const sourceLineId = positiveId(row.id);
    const variantId = positiveId(row.variant_id);
    const isDirect = CATSHOME_DIRECT_VARIANTS.has(variantId ?? '');
    const quantity = typeof row.quantity === 'number' && Number.isSafeInteger(row.quantity) && row.quantity > 0
      ? row.quantity : null;
    const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : '未命名來源品項';
    const variantTitle = typeof row.variant_title === 'string' ? row.variant_title.trim() : '';
    const label = isDirect
      ? variantId === '68622234321273' ? '貓的娘家｜3包（6L×3）' : '貓的娘家｜6包（6L×6）'
      : [title, variantTitle].filter(Boolean).join('｜');

    const line = { sourceLineId, variantId, label, quantity };
    // Never guess direct identity from title or SKU, including old snapshots.
    // Missing or duplicate source identity, quantity, or non-shippable rows
    // are unresolved, not permission to send the other parcel.
    if (!hasDirect || !sourceLineId || counts.get(sourceLineId) !== 1 || !variantId || quantity === null || row.requires_shipping === false) {
      unresolved.push(line);
    } else if (isDirect) {
      direct.push(line);
    } else {
      other.push(line);
    }
  }

  return {
    direct, other, unresolved, hasDirect,
    sourcePaid: order.financial_status === 'paid',
    sourceCancelled: Boolean(order.cancelled_at),
    // Deliberately no recipient, address, stock reservation or ship action.
    requiresShopifyGroupVerification: true as const,
  };
}
