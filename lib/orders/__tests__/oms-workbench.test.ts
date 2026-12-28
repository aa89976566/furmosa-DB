import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { OMS_FILTERS, ORDER_WORK_FILTERS, orderListVisibleWhere, orderWorkSort, orderWorkWhere, omsFilterWhere, omsProblemsWhere, taiwanToday, workbenchHref, workbenchVisibleWhere, omsSourceSearchWhere } from '../oms-workbench';
import { OMS_STATUSES } from '../oms';
import { legacyOrderCompletedByShipments } from '../../order-list';
import { mergeSearchWhere, orderSearchWhere } from '../../site-search';

describe('OMS workbench read-only queries', () => {
  it('has every stage, a problem bucket and a legacy-inclusive all view', () => {
    assert.equal(OMS_FILTERS.length, 7);
    for (const status of OMS_STATUSES) assert.deepEqual(omsFilterWhere(status), { omsStatus: status });
    assert.deepEqual(omsFilterWhere('invalid'), {});
    assert.equal(omsFilterWhere('issues'), omsProblemsWhere);
    assert.deepEqual(workbenchVisibleWhere.OR?.[0], { omsStatus: { not: null } });
    assert.match(JSON.stringify(workbenchVisibleWhere.OR?.[1]), /cancelled/);
  });
  it('puts ready first and sorts by order time with a stable tie breaker for all sources', () => {
    assert.deepEqual(ORDER_WORK_FILTERS.map((item) => item.label), ['待出貨', '全部訂單', '待處理', '待付款', '運送中', '已完成', '已取消']);
    for (const work of ['ready', 'all', 'done']) {
      assert.deepEqual(orderWorkSort(work), [{ orderedAt: 'desc' }, { id: 'desc' }]);
    }
    for (const work of ['now', 'waiting', 'shipping', 'cancelled', 'history', 'tests']) {
      assert.deepEqual(orderWorkSort(work), [{ orderedAt: 'asc' }, { id: 'asc' }]);
    }
    assert.ok(orderWorkWhere('ready').OR?.some(branch => branch.omsStatus === null));
    assert.equal(workbenchHref({ work: 'ready', page: '2' }, { source: 'line' }), '/orders?work=ready&source=line');
  });
  it('keeps unreviewed orders actionable regardless of payment', () => {
    assert.deepEqual(orderListVisibleWhere, { deletedAt: null, archivedAt: null, ...operationalOrderWhere });
    assert.deepEqual(orderWorkWhere('cancelled'), { status: 'cancelled' });
    const now = JSON.stringify(orderWorkWhere('now'));
    assert.match(now, /NEW/);
    assert.match(now, /REVIEW/);
    assert.match(now, /FULFILLMENT_PENDING/);
    assert.match(now, /FULFILLED/);
    assert.match(now, /none/);
    assert.deepEqual(orderWorkWhere('waiting'), { omsStatus: 'READY', paymentStatus: { in: ['unpaid', 'partial'] } });
    const ready = JSON.stringify(orderWorkWhere('ready'));
    const shipping = JSON.stringify(orderWorkWhere('shipping'));
    const done = JSON.stringify(orderWorkWhere('done'));
    assert.match(ready, /FULFILLMENT_PENDING/);
    assert.match(ready, /pending/);
    assert.match(shipping, /FULFILLED/);
    assert.match(shipping, /shipped/);
    assert.doesNotMatch(shipping, /FULFILLMENT_PENDING/);
    assert.match(done, /FULFILLED/);
    assert.match(done, /delivered/);
  });
  it('moves legacy orders with completed shipments from ready to done using the same receipt filter', () => {
    const ready = orderWorkWhere('ready').OR?.find(where => where.omsStatus === null);
    assert.deepEqual(ready, {
      omsStatus: null,
      status: { in: ['confirmed', 'packed'] },
      fulfillmentStatus: { in: ['pending', 'packed'] },
      NOT: { shipments: {
        some: { status: { in: ['delivered', 'received'] } },
        every: { status: { in: ['delivered', 'received', 'cancelled'] } },
      } },
    });
    const { NOT, ...legacyReadyFields } = ready!;
    assert.ok(orderWorkWhere('done').OR?.some(where => {
      return JSON.stringify(where) === JSON.stringify({ ...legacyReadyFields, ...NOT });
    }));
  });
  it('shows a legacy order as completed only once every active shipment is completed', () => {
    const order = { omsStatus: null, status: 'confirmed', fulfillmentStatus: 'pending' };
    const completed = (statuses: string[], fields = {}) => legacyOrderCompletedByShipments({
      ...order, ...fields, shipments: statuses.map(status => ({ status })),
    });
    assert.equal(completed(['received']), true);
    assert.equal(completed(['delivered', 'received', 'cancelled']), true);
    for (const statuses of [[], ['cancelled'], ['received', 'pending'], ['received', 'shipped'], ['received', 'packed']]) {
      assert.equal(completed(statuses), false);
    }
    assert.equal(completed(['received'], { omsStatus: 'FULFILLMENT_PENDING' }), false);
    assert.equal(completed(['received'], { status: 'cancelled' }), false);
    assert.equal(completed(['received'], { fulfillmentStatus: 'returned' }), false);
  });
  it('includes uninspected, null and nonempty issue flags, not only red flags', () => {
    assert.deepEqual(omsProblemsWhere.OR, [{ omsCheckedAt: null },
      { omsIssueFlags: { equals: Prisma.DbNull } }, { omsIssueFlags: { equals: Prisma.JsonNull } },
      { NOT: { omsIssueFlags: { equals: [] } } }]);
  });
  it('uses Taiwan midnight rather than machine timezone, including year rollover', () => {
    const a = taiwanToday(new Date('2026-08-30T15:59:59Z'));
    assert.equal(a.gte.toISOString(), '2026-08-29T16:00:00.000Z');
    assert.equal(a.lt.toISOString(), '2026-08-30T16:00:00.000Z');
    const b = taiwanToday(new Date('2026-12-31T16:00:00Z'));
    assert.equal(b.gte.toISOString(), '2026-12-31T16:00:00.000Z');
    assert.equal(b.lt.toISOString(), '2027-01-01T16:00:00.000Z');
  });
  it('preserves search/source and clears page when switching filters', () => {
    const href = workbenchHref({ source: 'shopify', q: '#123 & 小明', page: '4', oms: 'NEW' }, { oms: 'READY' });
    const params = new URL(href, 'https://test.invalid').searchParams;
    assert.equal(params.get('source'), 'shopify'); assert.equal(params.get('q'), '#123 & 小明');
    assert.equal(params.get('oms'), 'READY'); assert.equal(params.has('page'), false);
  });
  it('search does not remove visibility/OMS filters and supports snapshot recipients', () => {
    const base = { AND: [workbenchVisibleWhere, omsFilterWhere('REVIEW')] };
    const merged = mergeSearchWhere(base, { OR: [orderSearchWhere('小明'), omsSourceSearchWhere('小明')] });
    assert.equal(merged.AND.length, 3); assert.equal(base.AND.length, 2);
    assert.match(JSON.stringify(merged), /shipping_address/);
    assert.match(JSON.stringify(merged), /externalOrderName/);
  });
});

it('separates test fixtures from the live list and legacy queues without matching customer notes by substring', () => {
  const criteria = JSON.stringify(orderListVisibleWhere.NOT);
  assert.match(criteria, /oms-fixture-/);
  assert.match(criteria, /PREVIEW-/);
  assert.match(criteria, /OMS-TEST-/);
  assert.doesNotMatch(criteria, /"contains":/);
  assert.deepEqual(workbenchVisibleWhere.NOT, orderListVisibleWhere.NOT);
  assert.match(JSON.stringify(workbenchVisibleWhere.OR), /"omsStatus":null/);
});
