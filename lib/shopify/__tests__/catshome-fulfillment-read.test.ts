import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATSHOME_GROUP_QUERY, fetchCatshomeFulfillmentGroups, isCatshomeIsolatedReviewEnabled, reviewCatshomeFulfillmentGroups } from '../catshome-fulfillment-read';
import { CATSHOME_INSTALLATION_QUERY, CATSHOME_RUNTIME_DOMAIN } from '../catshome-runtime-probe';
import type { CatshomeGroupSource } from '../catshome-fulfillment-read';
import { planCatshomeSplit } from '../catshome-split-plan';

const time = '2027-01-01T00:00:00.000Z';
const gid = (resource: string, number: string) => 'gid://shopify/' + resource + '/' + number;
const authorizedInstallation = () => ({data:{shop:{myshopifyDomain:CATSHOME_RUNTIME_DOMAIN},currentAppInstallation:{id:'gid://shopify/AppInstallation/1066339467641',accessScopes:[{handle:'read_merchant_managed_fulfillment_orders'}]}}});
const source: CatshomeGroupSource = {
  orderId: '1001', sourceUpdatedAt: time, sourcePaid: true, sourceCancelled: false,
  direct: [
    { sourceLineId: '2001', variantId: '68622234321273', quantity: 1 },
    { sourceLineId: '2002', variantId: '68622234354041', quantity: 2 },
  ],
  other: [{ sourceLineId: '2003', variantId: '3001', quantity: 3 }],
  unresolved: [],
};
const mkLine = (n: number, v: string, qty: number, remaining = qty) => ({
  id: gid('FulfillmentOrderLineItem', String(4000 + n)),
  lineItem: { id: gid('LineItem', String(2000 + n)) },
  variant: { id: gid('ProductVariant', v) }, totalQuantity: qty, remainingQuantity: remaining, requiresShipping: true,
});
const mkFulfillment = (group: string, line: string, quantity: number) => ({
  id: gid('Fulfillment','9001'), status:'SUCCESS', displayStatus:'FULFILLED', updatedAt:time, deliveredAt:null,
  totalQuantity:quantity, requiresShipping:true,
  fulfillmentOrders:{pageInfo:{hasNextPage:false},nodes:[{id:gid('FulfillmentOrder',group)}]},
  fulfillmentLineItems:{pageInfo:{hasNextPage:false},nodes:[{quantity,lineItem:{id:gid('LineItem',line)}}]},
});
const mkGroup = (n: number, lines: ReturnType<typeof mkLine>[]) => ({
  id: gid('FulfillmentOrder', String(5000 + n)), status: 'OPEN', requestStatus: 'UNSUBMITTED',
  updatedAt: time, assignedLocation: { location: { id: gid('Location', '114718703993') } },
  supportedActions: [{action:'SPLIT'}, {action:'CREATE_FULFILLMENT'}],
  deliveryMethod: { methodType: 'SHIPPING' }, destination: { countryCode: 'TW' },
  lineItems: { pageInfo: { hasNextPage: false }, nodes: lines },
  fulfillments: { pageInfo: { hasNextPage: false }, nodes: [] as ReturnType<typeof mkFulfillment>[] },
});
function fixture() {
  return { data: { order: { id: gid('Order','1001'), updatedAt: time, cancelledAt: null as string | null,
    displayFinancialStatus: 'PAID', fulfillmentOrders: { pageInfo: { hasNextPage: false }, nodes: [
      mkGroup(1, [mkLine(1, '68622234321273', 1), mkLine(2, '68622234354041', 2)]),
      mkGroup(2, [mkLine(3, '3001', 3)]),
    ] } } } };
}
const groupNodes = (f: ReturnType<typeof fixture>) => f.data.order.fulfillmentOrders.nodes;
function check(f: unknown, expected: string[], s: CatshomeGroupSource = source) {
  const result = reviewCatshomeFulfillmentGroups(s, f);
  assert.equal(result.safeToFulfill, false);
  assert.equal(result.requiresManualMainlandAddressCheck, true);
  assert.equal(result.requiresSeparateStatusWorkflow, true);
  for (const issue of expected) assert.ok(result.issues.some(i => i === issue), 'missing issue ' + issue);
  return result;
}

test('separate groups at SAME location use exact source variant and line IDs, never location; read-only even when all match', () => {
  const r = check(fixture(), []);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.groups.map(g => [g.kind, g.assignedLocationId]), [['vendor_direct','114718703993'],['other','114718703993']]);
  assert.deepEqual(r.groups[0].lines.map(l => [l.variantId, l.remainingQuantity]), [['68622234321273',1], ['68622234354041',2]]);
});
test('mixed lines in one group block even with valid quantities', () => {
  const f = fixture(), nodes = groupNodes(f);
  nodes[0].lineItems.nodes.push(...nodes[1].lineItems.nodes);
  nodes.pop();
  assert.equal(check(f, ['GROUP_MIXED']).groups[0].kind, 'mixed');
});
test('separate and mixed groups allocate exact fulfillment-order line IDs, not source line IDs or warehouse names', () => {
  const separate=planCatshomeSplit(check(fixture(),[]));
  assert.equal(separate.state,'ALREADY_SEPARATE'); assert.equal(separate.safeToExecute,false);
  assert.deepEqual(separate.groups.map(g=>[g.sourceGroupId,g.vendorDirect.length,g.originalRoute.length]),[['5001',2,0],['5002',0,1]]);
  assert.ok(separate.groups.every(g=>g.vendorHqInventoryEligible===false));
  const f=fixture(), nodes=groupNodes(f);
  nodes[0].lineItems.nodes.push(...nodes[1].lineItems.nodes); nodes.pop();
  const p=planCatshomeSplit(check(f,['GROUP_MIXED']));
  assert.equal(p.state,'SPLIT_REVIEW_REQUIRED'); assert.equal(p.safeToExecute,false);
  assert.deepEqual(p.groups[0].vendorDirect.map(l=>[l.fulfillmentOrderLineId,l.sourceLineId,l.remainingQuantity]),[['4001','2001',1],['4002','2002',2]]);
  assert.deepEqual(p.groups[0].originalRoute.map(l=>[l.fulfillmentOrderLineId,l.remainingQuantity]),[['4003',3]]);
  assert.deepEqual([...p.issues].sort(),['MAINLAND_DESTINATION_REVIEW','MIXED_DESTINATION_REVIEW']);
  assert.equal(p.groups[0].vendorShippingPolicyTwd,0);
  assert.equal(p.groups[0].vendorShippingChargeTwd,null);
  assert.equal(p.groups[0].vendorDestinationReviewRequired,true);
});

test('TW alone does not verify mainland address or free freight in a separated source group', () => {
  const plan=planCatshomeSplit(check(fixture(),[]));
  assert.equal(plan.state,'ALREADY_SEPARATE');
  assert.deepEqual(plan.issues,['MAINLAND_DESTINATION_REVIEW']);
  assert.deepEqual(plan.groups.map(g=>[g.sourceGroupId,g.vendorShippingPolicyTwd,g.vendorShippingChargeTwd,g.vendorDestinationReviewRequired]),[['5001',0,null,true],['5002',null,null,false]]);
  assert.equal(plan.safeToExecute,false);
});

test('split planner blocks missing split action, partial quantities and stale or unverified group data', () => {
  const mixed=()=>{const f=fixture(), nodes=groupNodes(f);nodes[0].lineItems.nodes.push(...nodes[1].lineItems.nodes);nodes.pop();return f;};
  const noAction=mixed();groupNodes(noAction)[0].supportedActions=[];
  const a=planCatshomeSplit(check(noAction,['GROUP_MIXED']));assert.equal(a.state,'BLOCKED');assert.ok(a.issues.includes('MISSING_SPLIT_ACTION'));assert.deepEqual(a.groups,[]);
  const partial=mixed();groupNodes(partial)[0].lineItems.nodes[0].remainingQuantity=0;
  const b=planCatshomeSplit(check(partial,['GROUP_MIXED']));assert.equal(b.state,'BLOCKED');assert.ok(b.issues.includes('PARTIALLY_FULFILLED'));
  const stale=mixed();stale.data.order.updatedAt='2027-01-01T00:01:00Z';assert.equal(planCatshomeSplit(check(stale,['SOURCE_STALE'])).state,'BLOCKED');
  const malformed=mixed();groupNodes(malformed)[0].supportedActions=[{action:'UNKNOWN'}];assert.equal(planCatshomeSplit(check(malformed,['GROUP_ACTIONS_UNVERIFIED'])).state,'BLOCKED');
  const duplicate=mixed();groupNodes(duplicate)[0].lineItems.nodes[2].id=groupNodes(duplicate)[0].lineItems.nodes[0].id;assert.equal(planCatshomeSplit(check(duplicate,['LINE_DUPLICATE'])).state,'BLOCKED');
  const pickup=mixed();groupNodes(pickup)[0].deliveryMethod.methodType='PICK_UP';assert.equal(planCatshomeSplit(check(pickup,['GROUP_DELIVERY_UNSUPPORTED'])).state,'BLOCKED');
  const delivery=mixed();groupNodes(delivery)[0].destination.countryCode='US';assert.equal(planCatshomeSplit(check(delivery,['GROUP_DESTINATION_UNVERIFIED'])).state,'BLOCKED');
  const unpaid=mixed();unpaid.data.order.displayFinancialStatus='PENDING';assert.equal(planCatshomeSplit(check(unpaid,['SOURCE_UNPAID'])).state,'BLOCKED');
});
test('source order stale or wrong, missing, unpaid, cancelled and mismatched source lines', () => {
  const stale = fixture(); stale.data.order.updatedAt = '2027-01-01T00:01:00Z'; check(stale,['SOURCE_STALE']);
  const wrong = fixture(); wrong.data.order.id = gid('Order','9999'); assert.deepEqual(check(wrong,['ORDER_MISMATCH']).groups,[]);
  assert.deepEqual(check({data:{order:null}},['ORDER_NOT_FOUND']).groups,[]);
  const unpaid = fixture(); unpaid.data.order.displayFinancialStatus = 'PENDING'; check(unpaid,['SOURCE_UNPAID']);
  const cancelled = fixture(); cancelled.data.order.cancelledAt = time; check(cancelled,['SOURCE_CANCELLED']);
  check(fixture(), ['SOURCE_INVALID'], {...source, unresolved: [source.direct[0]]});
  check(fixture(), ['SOURCE_INVALID'], {...source, other: [source.direct[0], ...source.other]});
  check(fixture(), ['SOURCE_UNPAID','SOURCE_CANCELLED'], {...source, sourcePaid:false, sourceCancelled:true});
});
test('missing and paginated groups or lines are not complete', () => {
  const f=fixture(); f.data.order.fulfillmentOrders.pageInfo.hasNextPage=true; groupNodes(f)[0].lineItems.pageInfo.hasNextPage=true;
  check(f,['GROUP_PAGINATED','LINE_PAGINATED']);
  const absent=fixture(); groupNodes(absent).splice(0); check(absent,['GROUP_MISSING']);
  const missing=fixture(); groupNodes(missing)[0].lineItems.nodes.pop(); check(missing,['LINE_QUANTITY_MISMATCH']);
});
test('invalid quantities, foreign variant or duplicate source/group line identifiers', () => {
  const extra=fixture(); groupNodes(extra)[0].lineItems.nodes[0].totalQuantity=5; check(extra,['LINE_QUANTITY_MISMATCH']);
  const remaining=fixture(); groupNodes(remaining)[0].lineItems.nodes[0].remainingQuantity=5; check(remaining,['LINE_INVALID','LINE_QUANTITY_MISMATCH']);
  const variant=fixture(); groupNodes(variant)[0].lineItems.nodes[0].variant.id=gid('ProductVariant','3001'); check(variant,['LINE_MISMATCH','LINE_QUANTITY_MISMATCH']);
  const duplicate=fixture(); groupNodes(duplicate)[1].lineItems.nodes[0].id=groupNodes(duplicate)[0].lineItems.nodes[0].id; check(duplicate,['LINE_DUPLICATE']);
  const dupGroup=fixture(); groupNodes(dupGroup)[1].id=groupNodes(dupGroup)[0].id; check(dupGroup,['GROUP_DUPLICATE']);
  const unknownLine=fixture(); groupNodes(unknownLine)[0].lineItems.nodes[0].lineItem.id=gid('LineItem','9999'); check(unknownLine,['LINE_MISMATCH']);
});
test('closed, in progress and cancelled statuses only show source and remain on hold', () => {
  for (const status of ['CLOSED','IN_PROGRESS','CANCELLED','ON_HOLD']) {
    const f=fixture(); groupNodes(f)[0].status=status; groupNodes(f)[0].lineItems.nodes[0].remainingQuantity=0;
    const r=check(f,['GROUP_REQUIRES_REVIEW']); assert.equal(r.groups[0].status,status);
    assert.equal(r.groups[0].lines[0].remainingQuantity,0);
  }
});
test('unsupported pickup and country, mainland address remains manual for TW', () => {
  const f=fixture(); groupNodes(f)[0].deliveryMethod.methodType='PICKUP_POINT'; groupNodes(f)[0].destination.countryCode='US';
  check(f,['GROUP_DELIVERY_UNSUPPORTED','GROUP_DESTINATION_UNVERIFIED']);
  const missing=fixture(); groupNodes(missing)[0].destination.countryCode=''; check(missing,['GROUP_DESTINATION_UNVERIFIED']);
});
test('GraphQL failures do not expose group data or raw errors', () => {
  const f=fixture(); const r=check({...f, errors:[{ message:'private error detail'}]},['SOURCE_RESPONSE_INVALID']);
  assert.deepEqual(r.groups,[]); assert.ok(!JSON.stringify(r).includes('private error detail'));
});
test('fetch invokes only exact bounded read query; no redirect and no private fields', async () => {
  const config={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'};
  let calls=0;
  const request: typeof fetch = async (url, init) => {
    calls++;
    assert.equal(url,'https://'+CATSHOME_RUNTIME_DOMAIN+'/admin/api/2026-07/graphql.json');
    assert.equal(init?.method,'POST'); assert.equal(init?.redirect,'error'); assert.equal(init?.cache,'no-store');
    assert.equal(new Headers(init?.headers).get('X-Shopify-Access-Token'),'FAKE_TEST_TOKEN');
    if(calls===1) {
      assert.deepEqual(JSON.parse(String(init?.body)),{query:CATSHOME_INSTALLATION_QUERY,variables:{}});
      return new Response(JSON.stringify(authorizedInstallation()));
    }
    assert.deepEqual(JSON.parse(String(init?.body)),{query:CATSHOME_GROUP_QUERY, variables:{id:gid('Order','1001')}});
    assert.match(CATSHOME_GROUP_QUERY,/^query /);
    assert.doesNotMatch(CATSHOME_GROUP_QUERY,/mutation|email|phone|address|customer|tracking/i);
    return new Response(JSON.stringify(fixture()));
  };
  const r=await fetchCatshomeFulfillmentGroups(config,source,request);
  assert.equal(calls,2); assert.deepEqual(r.issues,[]); assert.equal(r.safeToFulfill,false);
  assert.ok(!JSON.stringify(r).includes(config.token));
  await assert.rejects(fetchCatshomeFulfillmentGroups({...config,domain:'proxy.example.com'}, source, request),/缺少有效/);
  await assert.rejects(fetchCatshomeFulfillmentGroups({...config,domain:'example.myshopify.com'}, source, request),/缺少有效/);
  assert.equal(calls,2);
});
test('fetch error messages are sanitized and fail closed', async () => {
  const config={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'};
  const afterInstallation=(response:()=>Response|Promise<Response>):typeof fetch=>async(_url,init)=>JSON.parse(String(init?.body)).query===CATSHOME_INSTALLATION_QUERY?new Response(JSON.stringify(authorizedInstallation())):response();
  for (const status of [401,403,429,500]) {
    const request = afterInstallation(()=> new Response('private error detail', {status}));
    await assert.rejects(fetchCatshomeFulfillmentGroups(config,source,request), (e: unknown) => e instanceof Error && !e.message.includes('private error detail') && !e.message.includes(config.token));
  }
  await assert.rejects(fetchCatshomeFulfillmentGroups(config,source,afterInstallation(()=>{throw Error('private error detail')})),/讀取連線失敗/);
  await assert.rejects(fetchCatshomeFulfillmentGroups(config,source,afterInstallation(()=>new Response('not json'))),/資料格式無效/);
});

test('isolated review requires explicit flag and known nonproduction environment', () => {
  assert.equal(isCatshomeIsolatedReviewEnabled({}),false);
  assert.equal(isCatshomeIsolatedReviewEnabled({CATSHOME_GROUP_REVIEW_TEST_MODE:'true'}),false);
  for (const env of [{VERCEL_ENV:'preview'}, {RAILWAY_ENVIRONMENT_NAME:'catshome-review'}, {NODE_ENV:'development'}]) {
    assert.equal(isCatshomeIsolatedReviewEnabled(env),false);
    assert.equal(isCatshomeIsolatedReviewEnabled({...env,CATSHOME_GROUP_REVIEW_TEST_MODE:'true'}),true);
  }
  for (const env of [{VERCEL_ENV:'production'}, {RAILWAY_ENVIRONMENT_NAME:'Production'}, {RAILWAY_ENVIRONMENT_NAME:'main'}, {NODE_ENV:'production'}]) {
    assert.equal(isCatshomeIsolatedReviewEnabled({...env,CATSHOME_GROUP_REVIEW_TEST_MODE:'true'}),false);
  }
  assert.equal(isCatshomeIsolatedReviewEnabled({CATSHOME_GROUP_REVIEW_TEST_MODE:'true',VERCEL_ENV:'preview',RAILWAY_ENVIRONMENT_NAME:'Production'}),false);
});

test('mixed order separate groups: local source record may be fulfilled but direct remains pending; no order or shipment mutation',()=>{
  const f=fixture(), groups=groupNodes(f);
  groups[1].status='CLOSED';groups[1].lineItems.nodes[0].remainingQuantity=0;
  groups[1].fulfillments.nodes.push(mkFulfillment('5002','2003',3));
  const r=check(f,['GROUP_REQUIRES_REVIEW']);
  assert.equal(r.groups[0].sourceProgress.state,'SOURCE_PENDING');
  assert.equal(r.groups[1].sourceProgress.state,'SOURCE_FULFILLED_RECORDED');
  assert.equal(r.groups[0].sourceProgress.safeToFulfill,false);assert.equal(r.groups[1].sourceProgress.safeToFulfill,false);
  f.data.order.updatedAt='2027-01-01T00:01:00Z';
  const stale=check(f,['SOURCE_STALE']);assert.deepEqual(stale.groups.map(g=>g.sourceProgress.state),['SOURCE_REVIEW','SOURCE_REVIEW']);
});

test('duplicated fulfillment identity across apparently exclusive groups invalidates both observations',()=>{
  const f=fixture(), groups=groupNodes(f);
  groups[0].lineItems.nodes[0].remainingQuantity=0;
  groups[0].fulfillments.nodes.push(mkFulfillment('5001','2001',1));
  groups[1].status='CLOSED';groups[1].lineItems.nodes[0].remainingQuantity=0;
  groups[1].fulfillments.nodes.push(mkFulfillment('5002','2003',3));
  const r=check(f,['GROUP_REQUIRES_REVIEW']);
  assert.deepEqual(r.groups.map(g=>g.sourceProgress.state),['SOURCE_REVIEW','SOURCE_REVIEW']);
  assert.ok(r.groups.every(g=>g.sourceProgress.issues.includes('PROGRESS_DUPLICATE')));
});

test('group adapter denies wrong installation or scope before any order query, even outside UI caller',async()=>{
  const config={domain:CATSHOME_RUNTIME_DOMAIN,token:'FAKE_TEST_TOKEN'};
  const wrong=authorizedInstallation();wrong.data.currentAppInstallation.id='gid://shopify/AppInstallation/99999';
  const absent=authorizedInstallation();absent.data.currentAppInstallation.accessScopes=[];
  for(const sourceResponse of [wrong,absent]) {
    let calls=0;
    await assert.rejects(fetchCatshomeFulfillmentGroups(config,source,async(_url,init)=>{
      calls++;assert.equal(JSON.parse(String(init?.body)).query,CATSHOME_INSTALLATION_QUERY);
      return new Response(JSON.stringify(sourceResponse));
    }),/未確認/);
    assert.equal(calls,1);
  }
});
