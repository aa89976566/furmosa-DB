/** Separate, source-observed group progress. A fulfillment record is NOT
 * evidence that a parcel physically shipped; never write HQ Order/Shipment. */
export type SourceProgress = 'SOURCE_PENDING' | 'SOURCE_PARTIAL' | 'SOURCE_FULFILLED_RECORDED' | 'SOURCE_IN_TRANSIT_RECORDED' | 'SOURCE_DELIVERED_RECORDED' | 'SOURCE_REVIEW';
export type SourceProgressIssue = 'PROGRESS_SOURCE_UNVERIFIED' | 'PROGRESS_PAGINATED' | 'PROGRESS_INVALID' | 'PROGRESS_CROSS_GROUP' | 'PROGRESS_DUPLICATE' | 'PROGRESS_LINE_MISMATCH' | 'PROGRESS_QUANTITY_MISMATCH' | 'PROGRESS_NOT_CONFIRMED';
type GroupInput = {
  groupId: string | null;
  kind: 'vendor_direct' | 'other' | 'mixed' | 'unresolved';
  status: string | null;
  lines: ReadonlyArray<{sourceLineId:string;totalQuantity:number;remainingQuantity:number}>;
};
type FulfillmentObservation = { fulfillmentId: string; status: string; displayStatus: string | null; quantity: number };
export type CatshomeSourceProgress = {
  state: SourceProgress; issues: SourceProgressIssue[]; expectedQuantity: number;
  fulfilledQuantity: number; records: FulfillmentObservation[];
  /** Even confirmed source progress does not authorize sending a parcel. */
  safeToFulfill: false;
};
const STATUSES = new Set(['CANCELLED','ERROR','FAILURE','SUCCESS']);
const DISPLAY = new Set(['ATTEMPTED_DELIVERY','CANCELED','CARRIER_PICKED_UP','CONFIRMED','DELAYED','DELIVERED','FAILURE','FULFILLED','IN_TRANSIT','LABEL_PRINTED','LABEL_PURCHASED','LABEL_VOIDED','MARKED_AS_FULFILLED','NOT_DELIVERED','OUT_FOR_DELIVERY','PICKED_UP','READY_FOR_PICKUP','SUBMITTED']);
const TRANSIT = new Set(['CARRIER_PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY']);
const NEED_REVIEW = new Set(['ATTEMPTED_DELIVERY','CANCELED','DELAYED','FAILURE','LABEL_VOIDED','NOT_DELIVERED']);
function object(value:unknown):Record<string,unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
}
function id(value:unknown, resource:string): string | null {
  return typeof value === 'string' ? new RegExp('^gid://shopify/' + resource + '/([1-9]\\d*)$').exec(value)?.[1] ?? null : null;
}
function date(value:unknown):boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}
function qty(value:unknown, allowZero=false):number|null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= (allowZero ? 0 : 1) ? value : null;
}
export function invalidateCatshomeProgress(status: CatshomeSourceProgress): CatshomeSourceProgress {
  return {...status,state:'SOURCE_REVIEW',issues:[...new Set<SourceProgressIssue>([...status.issues,'PROGRESS_SOURCE_UNVERIFIED'])],safeToFulfill:false};
}
export function observeCatshomeSourceProgress(group:GroupInput, raw:unknown):CatshomeSourceProgress {
  const issues=new Set<SourceProgressIssue>(), records:FulfillmentObservation[]=[];
  const expected=new Map<string,{total:number;fulfilled:number}>(), observed=new Map<string,number>();
  const fulfillmentIds=new Set<string>();
  let expectedQuantity=0, fulfilledQuantity=0;
  if (!group.groupId || !['vendor_direct','other'].includes(group.kind) || !group.status || !group.lines.length) issues.add('PROGRESS_SOURCE_UNVERIFIED');
  for(const line of group.lines) {
    if (!/^[1-9]\d*$/.test(line.sourceLineId) || qty(line.totalQuantity)===null || qty(line.remainingQuantity,true)===null || line.remainingQuantity>line.totalQuantity) {
      issues.add('PROGRESS_INVALID'); continue;
    }
    const prior=expected.get(line.sourceLineId)??{total:0,fulfilled:0};
    expected.set(line.sourceLineId,{total:prior.total+line.totalQuantity,fulfilled:prior.fulfilled+line.totalQuantity-line.remainingQuantity});
    expectedQuantity+=line.totalQuantity;
  }
  if (!Number.isSafeInteger(expectedQuantity)) issues.add('PROGRESS_INVALID');
  const connection=object(raw);
  if (object(connection.pageInfo).hasNextPage!==false) issues.add('PROGRESS_PAGINATED');
  if (!Array.isArray(connection.nodes) || connection.nodes.length>3) issues.add('PROGRESS_INVALID');
  else for(const node of connection.nodes) {
    const f=object(node), fulfillmentId=id(f.id,'Fulfillment');
    const status=typeof f.status==='string' && STATUSES.has(f.status) ? f.status : null;
    const display=typeof f.displayStatus==='string' && DISPLAY.has(f.displayStatus) ? f.displayStatus : null;
    const quantity=qty(f.totalQuantity);
    let invalid=false;
    if (!fulfillmentId || !status || !date(f.updatedAt) || quantity===null || f.requiresShipping!==true || (f.displayStatus!==null && !display)) {
      issues.add('PROGRESS_INVALID'); continue;
    }
    if (fulfillmentIds.has(fulfillmentId)) {issues.add('PROGRESS_DUPLICATE'); continue;}
    fulfillmentIds.add(fulfillmentId);
    const linked=object(f.fulfillmentOrders);
    if (object(linked.pageInfo).hasNextPage!==false) {issues.add('PROGRESS_PAGINATED'); invalid=true;}
    if (!Array.isArray(linked.nodes) || linked.nodes.length!==1 || id(object(linked.nodes[0]).id,'FulfillmentOrder')!==group.groupId) {
      issues.add('PROGRESS_CROSS_GROUP'); invalid=true;
    }
    const lineConn=object(f.fulfillmentLineItems);
    if (object(lineConn.pageInfo).hasNextPage!==false) {issues.add('PROGRESS_PAGINATED'); invalid=true;}
    const items=new Map<string,number>();
    let itemQty=0;
    if (!Array.isArray(lineConn.nodes) || !lineConn.nodes.length || lineConn.nodes.length>10) {
      issues.add('PROGRESS_INVALID'); invalid=true;
    } else for(const n of lineConn.nodes) {
      const row=object(n), lineId=id(object(row.lineItem).id,'LineItem'), q=qty(row.quantity);
      if (!lineId || q===null || !expected.has(lineId) || items.has(lineId)) {issues.add('PROGRESS_LINE_MISMATCH'); invalid=true; continue;}
      items.set(lineId,q); itemQty+=q;
    }
    if (!Number.isSafeInteger(itemQty) || itemQty!==quantity) {issues.add('PROGRESS_QUANTITY_MISMATCH'); invalid=true;}
    if (status!=='SUCCESS' || (display && NEED_REVIEW.has(display))) {issues.add('PROGRESS_NOT_CONFIRMED'); invalid=true;}
    if (display==='DELIVERED' && !date(f.deliveredAt)) {issues.add('PROGRESS_NOT_CONFIRMED'); invalid=true;}
    if (invalid) continue;
    for(const [lineId,q] of items) {
      const total=(observed.get(lineId)??0)+q;
      if (!Number.isSafeInteger(total) || total>(expected.get(lineId)?.fulfilled??0)) issues.add('PROGRESS_QUANTITY_MISMATCH');
      observed.set(lineId,total);
    }
    fulfilledQuantity+=quantity;
    records.push({fulfillmentId,status,displayStatus:display,quantity});
  }
  for(const [lineId,expectedLine] of expected) if ((observed.get(lineId)??0)!==expectedLine.fulfilled) issues.add('PROGRESS_QUANTITY_MISMATCH');
  if (!Number.isSafeInteger(fulfilledQuantity) || fulfilledQuantity>expectedQuantity) issues.add('PROGRESS_QUANTITY_MISMATCH');
  // CLOSED may be an administrative closure; it never proves actual dispatch.
  if (group.status==='CANCELLED'||group.status==='ON_HOLD'||group.status==='INCOMPLETE' || (group.status==='CLOSED' && fulfilledQuantity!==expectedQuantity)) issues.add('PROGRESS_NOT_CONFIRMED');
  let state:SourceProgress='SOURCE_REVIEW';
  if (!issues.size && expectedQuantity>0) {
    if (fulfilledQuantity===0) state='SOURCE_PENDING';
    else if (fulfilledQuantity<expectedQuantity) state='SOURCE_PARTIAL';
    else if (records.every(r=>r.displayStatus==='DELIVERED')) state='SOURCE_DELIVERED_RECORDED';
    else if (records.every(r=>r.displayStatus==='DELIVERED'||(r.displayStatus!==null&&TRANSIT.has(r.displayStatus)))) state='SOURCE_IN_TRANSIT_RECORDED';
    else state='SOURCE_FULFILLED_RECORDED';
  }
  return {state,issues:[...issues],expectedQuantity,fulfilledQuantity,records,safeToFulfill:false};
}
