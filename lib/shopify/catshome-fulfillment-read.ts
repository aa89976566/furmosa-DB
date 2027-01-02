/** A bounded, read-only Shopify fulfillment-group adapter. It never creates a
 * Shipment, writes a Shopify fulfillment, or authorizes warehouse picking.
 * Catalog shipping profiles can share the same assigned location, so the exact
 * source line/variant identifiers, not location names, determine the vendor. */

import { CATSHOME_RUNTIME_DOMAIN, requireCatshomeRuntimeInstallation } from './catshome-runtime-probe';
import { invalidateCatshomeProgress, observeCatshomeSourceProgress, type CatshomeSourceProgress } from './catshome-fulfillment-progress';

const VARIANTS = new Set(['68622234321273', '68622234354041']);
const STATUSES = new Set(['CANCELLED', 'CLOSED', 'INCOMPLETE', 'IN_PROGRESS', 'ON_HOLD', 'OPEN', 'SCHEDULED']);
const REQUEST_STATUSES = new Set(['ACCEPTED', 'CANCELLATION_ACCEPTED', 'CANCELLATION_REJECTED', 'CANCELLATION_REQUESTED', 'CLOSED', 'REJECTED', 'SUBMITTED', 'UNSUBMITTED']);
const METHODS = new Set(['LOCAL', 'NONE', 'PICKUP_POINT', 'PICK_UP', 'RETAIL', 'SHIPPING']);
const ACTIONS = new Set(['CANCEL_FULFILLMENT_ORDER', 'CREATE_FULFILLMENT', 'EXTERNAL', 'HOLD', 'MARK_AS_OPEN', 'MERGE', 'MOVE', 'RELEASE_HOLD', 'REPORT_PROGRESS', 'REQUEST_CANCELLATION', 'REQUEST_FULFILLMENT', 'SPLIT']);

export const CATSHOME_GROUP_QUERY = `query CatshomeFulfillmentRead($id: ID!) {
  order(id: $id) {
    id updatedAt cancelledAt displayFinancialStatus
    fulfillmentOrders(first: 10, displayable: false) {
      pageInfo { hasNextPage }
      nodes { id status requestStatus updatedAt
        supportedActions { action }
        assignedLocation { location { id } }
        deliveryMethod { methodType }
        destination { countryCode }
        lineItems(first: 20) {
          pageInfo { hasNextPage }
          nodes { id lineItem { id } variant { id } totalQuantity remainingQuantity requiresShipping }
        }
        fulfillments(first: 3) {
          pageInfo { hasNextPage }
          nodes { id status displayStatus updatedAt deliveredAt totalQuantity requiresShipping
            fulfillmentOrders(first: 2) { pageInfo { hasNextPage } nodes { id } }
            fulfillmentLineItems(first: 10) { pageInfo { hasNextPage } nodes { quantity lineItem { id } } }
          }
        }
      }
    }
  }
}`;

type SourceLine = { sourceLineId: string | null; variantId: string | null; quantity: number | null };
export type CatshomeGroupSource = { orderId: string; sourceUpdatedAt: string; sourcePaid: boolean; sourceCancelled: boolean; direct: readonly SourceLine[]; other: readonly SourceLine[]; unresolved: readonly SourceLine[] };

export type CatshomeGroupIssue = 'SOURCE_INVALID' | 'SOURCE_STALE' | 'SOURCE_UNPAID' | 'SOURCE_CANCELLED' | 'ORDER_NOT_FOUND' | 'ORDER_MISMATCH' | 'SOURCE_RESPONSE_INVALID' | 'GROUP_PAGINATED' | 'GROUP_MISSING' | 'GROUP_DUPLICATE' | 'GROUP_INVALID' | 'GROUP_MIXED' | 'GROUP_REQUIRES_REVIEW' | 'GROUP_LOCATION_MISSING' | 'GROUP_DELIVERY_UNSUPPORTED' | 'GROUP_DESTINATION_UNVERIFIED' | 'GROUP_ACTIONS_UNVERIFIED' | 'LINE_PAGINATED' | 'LINE_INVALID' | 'LINE_DUPLICATE' | 'LINE_MISMATCH' | 'LINE_QUANTITY_MISMATCH';
type GroupKind = 'vendor_direct' | 'other' | 'mixed' | 'unresolved';
type GroupLine = { fulfillmentOrderLineId: string; sourceLineId: string; variantId: string; totalQuantity: number; remainingQuantity: number };
export type CatshomeGroup = { groupId: string | null; kind: GroupKind; status: string | null; requestStatus: string | null; updatedAt: string | null; assignedLocationId: string | null; deliveryMethod: string | null; destinationCountryCode: string | null; supportedActions: string[]; lines: GroupLine[]; sourceProgress: CatshomeSourceProgress };
export type CatshomeGroupReview = { sourceOrderId: string; groups: CatshomeGroup[]; issues: CatshomeGroupIssue[]; /** This is an inspection only, not permission to ship. */ safeToFulfill: false; requiresManualMainlandAddressCheck: true; requiresSeparateStatusWorkflow: true };

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function id(value: unknown, resource: string): string | null {
  if (typeof value !== 'string') return null;
  const match = new RegExp(`^gid://shopify/${resource}/([1-9]\\d*)$`).exec(value);
  return match?.[1] ?? null;
}
function digits(value: unknown): string | null {
  return typeof value === 'string' && /^[1-9]\d*$/.test(value) ? value : null;
}
function date(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const d = new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}
function quantity(value: unknown, allowZero = false): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1) ? value : null;
}
function enumValue(value: unknown, known: ReadonlySet<string>): string | null {
  return typeof value === 'string' && known.has(value) ? value : null;
}

/** Strict source matching: stale, incomplete, duplicated, mixed, unknown or
 * non-shipping data can never become a warehouse/dispatch authorization. */
export function reviewCatshomeFulfillmentGroups(source: CatshomeGroupSource, response: unknown): CatshomeGroupReview {
  const issues = new Set<CatshomeGroupIssue>();
  const groups: CatshomeGroup[] = [];
  const sourceOrderId = digits(source.orderId) ?? '';
  const sourceUpdatedAt = date(source.sourceUpdatedAt);
  const result = (): CatshomeGroupReview => ({ sourceOrderId, groups, issues: [...issues], safeToFulfill: false, requiresManualMainlandAddressCheck: true, requiresSeparateStatusWorkflow: true });
  const sourceLines = new Map<string, { variantId: string; qty: number }>();
  for (const [kind, list] of [['direct', source.direct], ['other', source.other]] as const) {
    for (const line of list) {
      const lineId = digits(line.sourceLineId), variantId = digits(line.variantId), qty = quantity(line.quantity);
      if (!lineId || !variantId || qty === null || sourceLines.has(lineId) || (kind === 'direct') !== VARIANTS.has(variantId)) {
        issues.add('SOURCE_INVALID'); continue;
      }
      sourceLines.set(lineId, { variantId, qty });
    }
  }
  if (!sourceOrderId || !sourceUpdatedAt || !source.direct.length || source.unresolved.length || !sourceLines.size) issues.add('SOURCE_INVALID');
  if (!source.sourcePaid) issues.add('SOURCE_UNPAID');
  if (source.sourceCancelled) issues.add('SOURCE_CANCELLED');

  const envelope = object(response);
  if ('errors' in envelope && (!Array.isArray(envelope.errors) || envelope.errors.length > 0)) { issues.add('SOURCE_RESPONSE_INVALID'); return result(); }
  const data = object(envelope.data), order = object(data.order);
  if (data.order === null || !Object.keys(order).length) { issues.add('ORDER_NOT_FOUND'); return result(); }
  if (id(order.id, 'Order') !== sourceOrderId) { issues.add('ORDER_MISMATCH'); return result(); }
  if (!sourceUpdatedAt || date(order.updatedAt) !== sourceUpdatedAt) issues.add('SOURCE_STALE');
  if (order.displayFinancialStatus !== 'PAID') issues.add('SOURCE_UNPAID');
  if (order.cancelledAt !== null) issues.add('SOURCE_CANCELLED'); // including missing data

  const connection = object(order.fulfillmentOrders);
  if (object(connection.pageInfo).hasNextPage !== false) issues.add('GROUP_PAGINATED');
  if (!Array.isArray(connection.nodes) || !connection.nodes.length || connection.nodes.length > 10) { issues.add('GROUP_MISSING'); return result(); }
  const groupIds = new Set<string>(), groupLineIds = new Set<string>();
  const totals = new Map<string, number>();
  for (const rawGroup of connection.nodes) {
    const g = object(rawGroup), groupId = id(g.id, 'FulfillmentOrder');
    const status = enumValue(g.status, STATUSES), requestStatus = enumValue(g.requestStatus, REQUEST_STATUSES);
    const updatedAt = date(g.updatedAt), assignedLocationId = id(object(object(g.assignedLocation).location).id, 'Location');
    const method = enumValue(object(g.deliveryMethod).methodType, METHODS);
    const countryRaw = object(g.destination).countryCode;
    const country = typeof countryRaw === 'string' && /^[A-Z]{2}$/.test(countryRaw) ? countryRaw : null;
    const supportedActions: string[] = [];
    if (!Array.isArray(g.supportedActions) || g.supportedActions.length > ACTIONS.size) issues.add('GROUP_ACTIONS_UNVERIFIED');
    else for (const rawAction of g.supportedActions) {
      const action = enumValue(object(rawAction).action, ACTIONS);
      if (!action || supportedActions.includes(action)) issues.add('GROUP_ACTIONS_UNVERIFIED');
      else supportedActions.push(action);
    }
    if (!groupId || !status || !requestStatus || !updatedAt) issues.add('GROUP_INVALID');
    if (groupId && groupIds.has(groupId)) issues.add('GROUP_DUPLICATE');
    if (groupId) groupIds.add(groupId);
    if (!assignedLocationId) issues.add('GROUP_LOCATION_MISSING');
    if (status !== 'OPEN' || requestStatus !== 'UNSUBMITTED') issues.add('GROUP_REQUIRES_REVIEW');

    const lines: GroupLine[] = [];
    const lineConnection = object(g.lineItems);
    if (object(lineConnection.pageInfo).hasNextPage !== false) issues.add('LINE_PAGINATED');
    let invalid = false, direct = false, other = false;
    if (!Array.isArray(lineConnection.nodes) || !lineConnection.nodes.length || lineConnection.nodes.length > 20) {
      issues.add('LINE_INVALID'); invalid = true;
    } else for (const rawLine of lineConnection.nodes) {
      const line = object(rawLine);
      const groupLineId = id(line.id, 'FulfillmentOrderLineItem');
      const sourceLineId = id(object(line.lineItem).id, 'LineItem');
      const variantId = id(object(line.variant).id, 'ProductVariant');
      const totalQuantity = quantity(line.totalQuantity), remainingQuantity = quantity(line.remainingQuantity, true);
      if (!groupLineId || !sourceLineId || !variantId || totalQuantity === null || remainingQuantity === null || remainingQuantity > totalQuantity || line.requiresShipping !== true) {
        issues.add('LINE_INVALID'); invalid = true; continue;
      }
      if (groupLineIds.has(groupLineId)) { issues.add('LINE_DUPLICATE'); invalid = true; continue; }
      groupLineIds.add(groupLineId);
      const expected = sourceLines.get(sourceLineId);
      if (!expected || expected.variantId !== variantId) { issues.add('LINE_MISMATCH'); invalid = true; continue; }
      const sum = (totals.get(sourceLineId) ?? 0) + totalQuantity;
      if (!Number.isSafeInteger(sum) || sum > expected.qty) { issues.add('LINE_QUANTITY_MISMATCH'); invalid = true; }
      totals.set(sourceLineId, sum);
      if (VARIANTS.has(variantId)) direct = true; else other = true;
      lines.push({ fulfillmentOrderLineId: groupLineId, sourceLineId, variantId, totalQuantity, remainingQuantity });
    }
    if (direct && other) issues.add('GROUP_MIXED');
    if (direct && method !== 'SHIPPING') issues.add('GROUP_DELIVERY_UNSUPPORTED');
    // A TW country code is NOT proof that the address is on Taiwan's main island.
    if (direct && country !== 'TW') issues.add('GROUP_DESTINATION_UNVERIFIED');
    if (!method) issues.add('GROUP_DELIVERY_UNSUPPORTED');
    const kind: GroupKind = invalid || (!direct && !other) ? 'unresolved' : direct && other ? 'mixed' : direct ? 'vendor_direct' : 'other';
    groups.push({ groupId, kind, status, requestStatus, updatedAt, assignedLocationId, deliveryMethod: method, destinationCountryCode: country, supportedActions, lines,
      sourceProgress: observeCatshomeSourceProgress({ groupId, kind, status, lines }, g.fulfillments) });
  }
  for (const [lineId, expected] of sourceLines) if (totals.get(lineId) !== expected.qty) issues.add('LINE_QUANTITY_MISMATCH');
  // A fulfillment ID must not appear as independently attributed to two
  // groups, even when a response inconsistently claims exclusive membership.
  const progressOwners = new Map<string, CatshomeGroup[]>();
  for (const group of groups) for (const record of group.sourceProgress.records) {
    const owners = progressOwners.get(record.fulfillmentId) ?? [];
    owners.push(group); progressOwners.set(record.fulfillmentId, owners);
  }
  for (const owners of progressOwners.values()) if (owners.length > 1) {
    for (const group of owners) group.sourceProgress = {
      ...invalidateCatshomeProgress(group.sourceProgress),
      issues: [...new Set([...group.sourceProgress.issues, 'PROGRESS_SOURCE_UNVERIFIED' as const, 'PROGRESS_DUPLICATE' as const])],
    };
  }
  // Any source mismatch/partial group list invalidates progress for all groups.
  // A closed or in-progress group may still have factually observed records:
  // GROUP_REQUIRES_REVIEW alone does not invalidate a source observation.
  if ([...issues].some(issue=>issue!=='GROUP_REQUIRES_REVIEW')) {
    for (const group of groups) group.sourceProgress=invalidateCatshomeProgress(group.sourceProgress);
  }
  return result();
}

/** A deliberate opt-in for named, isolated review environments only. */
export function isCatshomeIsolatedReviewEnabled(env: Record<string, string | undefined>): boolean {
  if (env.CATSHOME_GROUP_REVIEW_TEST_MODE !== 'true' || env.VERCEL_ENV === 'production'
      || env.RAILWAY_ENVIRONMENT_NAME?.toLowerCase() === 'production') return false;
  return env.VERCEL_ENV === 'preview' || env.RAILWAY_ENVIRONMENT_NAME === 'catshome-review'
    || (env.NODE_ENV === 'development' && !env.VERCEL_ENV && !env.RAILWAY_ENVIRONMENT_NAME);
}

export class CatshomeGroupReadError extends Error {}

/** Dedicated read query, using only an existing server-side token. No address,
 * email, phone, customer name, payment or tracking data is requested. */
export async function fetchCatshomeFulfillmentGroups(config: { domain: string; token: string }, source: CatshomeGroupSource, request: typeof fetch = fetch): Promise<CatshomeGroupReview> {
  const domain = config.domain.trim().toLowerCase();
  if (domain !== CATSHOME_RUNTIME_DOMAIN || !config.token.trim() || !digits(source.orderId)) throw new CatshomeGroupReadError('缺少有效 Shopify 店家、訂單或唯讀憑證');
  // Enforce installation and scope at the read boundary, not only at its UI caller.
  await requireCatshomeRuntimeInstallation({domain,token:config.token},request);
  let res: Response;
  try {
    res = await request(`https://${domain}/admin/api/2026-07/graphql.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Shopify-Access-Token': config.token },
      body: JSON.stringify({ query: CATSHOME_GROUP_QUERY, variables: { id: `gid://shopify/Order/${source.orderId}` } }),
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8_000),
    });
  } catch { throw new CatshomeGroupReadError('Shopify 履約群組讀取連線失敗；保持直寄待分流'); }
  if (res.status === 401 || res.status === 403) throw new CatshomeGroupReadError('Shopify 履約群組唯讀授權不足；保持直寄待分流');
  if (res.status === 429) throw new CatshomeGroupReadError('Shopify 暫時限制查詢頻率；未修改任何貨件');
  if (!res.ok) throw new CatshomeGroupReadError('Shopify 履約群組讀取失敗；未修改任何貨件');
  let json: unknown;
  try { json = await res.json(); } catch { throw new CatshomeGroupReadError('Shopify 履約資料格式無效；未修改任何貨件'); }
  return reviewCatshomeFulfillmentGroups(source, json);
}
