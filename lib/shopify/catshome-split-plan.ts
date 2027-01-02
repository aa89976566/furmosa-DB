import type { CatshomeGroupReview } from './catshome-fulfillment-read';

const DIRECT = new Set(['68622234321273', '68622234354041']);
const positiveId = (id: string | null) => typeof id === 'string' && /^[1-9]\d*$/.test(id);

type PlanLine = { fulfillmentOrderLineId: string; sourceLineId: string; variantId: string; remainingQuantity: number };
type PlannedGroup = {
  sourceGroupId: string;
  sourceGroupUpdatedAt: string;
  vendorDirect: PlanLine[];
  originalRoute: PlanLine[];
  /** Conditional mainland delivery policy only; never an observed charge. */
  vendorShippingPolicyTwd: 0 | null;
  /** Neither country code nor a split allocation proves the actual shipping charge. */
  vendorShippingChargeTwd: null;
  /** No mainland address was checked in this read-only planner. */
  vendorDestinationReviewRequired: boolean;
  vendorHqInventoryEligible: false;
};
type PlanIssue = 'SOURCE_BLOCKED' | 'GROUP_UNVERIFIED' | 'MISSING_SPLIT_ACTION' | 'PARTIALLY_FULFILLED' | 'MIXED_DESTINATION_REVIEW' | 'MAINLAND_DESTINATION_REVIEW';
export type CatshomeSplitPlan = {
  state: 'BLOCKED' | 'ALREADY_SEPARATE' | 'SPLIT_REVIEW_REQUIRED';
  sourceOrderId: string;
  groups: PlannedGroup[];
  issues: PlanIssue[];
  /** A prospective allocation, never a Shopify mutation input, READY gate or dispatch command. */
  safeToExecute: false;
};

/** Use the validated fulfillment-order line identity, never an order-line ID
 * or location name as a Shopify split target. This read-only planner expresses
 * a candidate allocation and intentionally does not allow writing fulfillment,
 * assuming local stock or treating TW as proof of a mainland delivery address.
 */
export function planCatshomeSplit(review: CatshomeGroupReview): CatshomeSplitPlan {
  const issues = new Set<PlanIssue>();
  const groups: PlannedGroup[] = [];
  const result = (state: CatshomeSplitPlan['state']): CatshomeSplitPlan => ({
    state, sourceOrderId: review.sourceOrderId, groups: state === 'BLOCKED' ? [] : groups,
    issues: [...issues], safeToExecute: false,
  });
  if (!positiveId(review.sourceOrderId) || !review.groups.length || review.issues.some(i => i !== 'GROUP_MIXED' && i !== 'GROUP_REQUIRES_REVIEW')) {
    issues.add('SOURCE_BLOCKED'); return result('BLOCKED');
  }
  const mixed = review.groups.some(g => g.kind === 'mixed');
  const groupIds = new Set<string>(), lineIds = new Set<string>();
  for (const g of review.groups) {
    if (!g.groupId || !positiveId(g.groupId) || groupIds.has(g.groupId) || !g.updatedAt || !Number.isFinite(Date.parse(g.updatedAt))
      || !g.lines.length || g.kind === 'unresolved') { issues.add('GROUP_UNVERIFIED'); continue; }
    groupIds.add(g.groupId);
    const vendorDirect: PlanLine[] = [], originalRoute: PlanLine[] = [];
    for (const line of g.lines) {
      if (!positiveId(line.fulfillmentOrderLineId) || lineIds.has(line.fulfillmentOrderLineId) || !positiveId(line.sourceLineId)
        || !positiveId(line.variantId) || !Number.isSafeInteger(line.totalQuantity) || line.totalQuantity < 1
        || !Number.isSafeInteger(line.remainingQuantity) || line.remainingQuantity < 0 || line.remainingQuantity > line.totalQuantity) {
        issues.add('GROUP_UNVERIFIED'); continue;
      }
      lineIds.add(line.fulfillmentOrderLineId);
      const { fulfillmentOrderLineId, sourceLineId, variantId, remainingQuantity } = line;
      (DIRECT.has(variantId) ? vendorDirect : originalRoute).push({ fulfillmentOrderLineId, sourceLineId, variantId, remainingQuantity });
    }
    const actualKind = vendorDirect.length ? originalRoute.length ? 'mixed' : 'vendor_direct' : 'other';
    if (actualKind !== g.kind || (!vendorDirect.length && !originalRoute.length)) issues.add('GROUP_UNVERIFIED');
    if (g.sourceProgress.issues.some(i=>i!=='PROGRESS_SOURCE_UNVERIFIED') || (!mixed && g.sourceProgress.issues.length)) issues.add('GROUP_UNVERIFIED');
    if (g.kind === 'mixed') {
      if (g.status !== 'OPEN' || g.requestStatus !== 'UNSUBMITTED' || !g.supportedActions.includes('SPLIT')) issues.add('MISSING_SPLIT_ACTION');
      if (g.lines.some(l => l.remainingQuantity !== l.totalQuantity) || g.sourceProgress.records.length > 0) issues.add('PARTIALLY_FULFILLED');
      if (g.deliveryMethod !== 'SHIPPING' || g.destinationCountryCode !== 'TW') issues.add('GROUP_UNVERIFIED');
      // Shopify split can replace group IDs and does not prove a distinct
      // destination. Require a later fresh read plus manual address verification.
      issues.add('MIXED_DESTINATION_REVIEW');
    }
    // In a mixed source response, non-mixed observations may be invalidated
    // globally; do not infer their real fulfillment or warehouse assignment.
    const vendorDestinationReviewRequired = vendorDirect.length > 0;
    if (vendorDestinationReviewRequired) issues.add('MAINLAND_DESTINATION_REVIEW');
    groups.push({sourceGroupId:g.groupId,sourceGroupUpdatedAt:g.updatedAt,vendorDirect,originalRoute,
      vendorShippingPolicyTwd:vendorDestinationReviewRequired ? 0 : null,
      vendorShippingChargeTwd:null,vendorDestinationReviewRequired,vendorHqInventoryEligible:false});
  }
  if (!groups.some(g=>g.vendorDirect.length)) issues.add('GROUP_UNVERIFIED');
  if ([...issues].some(i=>i!=='MIXED_DESTINATION_REVIEW' && i!=='MAINLAND_DESTINATION_REVIEW')) return result('BLOCKED');
  return result(mixed ? 'SPLIT_REVIEW_REQUIRED' : 'ALREADY_SEPARATE');
}
