import { record, sourceFulfillmentLines } from '../shopify/intake-policy';
import type { OmsIssue } from './oms';

// The existing OMS writes one delivery address and carrier for a whole order and
// marks the entire order shipped when that shipment is shipped. Until group-level
// fulfillment/address and status are supported, never put Cat's Home into that queue.
const CATSHOME_DIRECT_VARIANTS = new Set(['68622234321273', '68622234354041']);
const CATSHOME_HQ_PRODUCT_ID = '3dfdef78-57e2-4753-9fb4-645393800c2d';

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
  if (!order || !(order.source === 'shopify' || order.omsStatus || (order.externalStore && order.externalOrderId))) return null;
  const issue = catshomeDirectReviewIssue(order.shopifySnapshot, [...(order.items ?? []), ...shipmentItems]);
  return issue ? `廠商直寄待分流｜${issue.message} 此既有出貨單不得列印揀貨單或變更狀態（包括取消），避免同步整張訂單。` : null;
}
