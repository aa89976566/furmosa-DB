import assert from 'node:assert/strict';
import test from 'node:test';
import { lineKey } from '../../orders/purchase-progress';
import { operationalOrderWhere } from '../../orders/test-visibility';
import { eligible, entityType, loadSupplyPriority, newest, pending } from '../supply-priority';

function item(id: string, productId: string, orderId: string | null, mode = 'order') {
  return {
    id, productId, variantKey: 'variant-' + id, quantity: 20, shipment: { orderId },
    product: { sku: 'HQ-' + productId, notes: mode ? '[HQ供貨] ' + mode : null },
  };
}
type Item = ReturnType<typeof item>;

function fixture(items: Item[], changes: [Item, string][] = []) {
  return {
    shipmentItem: { findMany: async (args: unknown) => {
      assert.deepEqual(args, {
        where: { ...pending, product: { status: 'active', productCategory: 'STANDARD' } },
        select: {
          id: true, productId: true, variantKey: true, quantity: true,
          shipment: { select: { orderId: true } }, product: { select: { sku: true, notes: true } },
        },
      });
      return items;
    } },
    statusAuditLog: { findMany: async (args: unknown) => {
      assert.ok(items.length, '無明細時不應讀取進度');
      const keys = items.map(lineKey);
      assert.deepEqual(args, {
        where: { entityType, entityId: { in: keys } }, orderBy: newest,
        select: { entityId: true, newStatus: true },
      });
      return changes.map(([row, newStatus]) => ({ entityId: lineKey(row), newStatus }))
        .filter(log => keys.includes(log.entityId));
    } },
  } as unknown as Parameters<typeof loadSupplyPriority>[0];
}

test('沿用已付待出貨訂單條件，查詢排除測試單、草稿、特殊商品且不讀成本', async () => {
  assert.deepEqual(eligible, {
    ...operationalOrderWhere, archivedAt: null, deletedAt: null,
    externalStore: { not: null }, externalOrderId: { not: null },
    status: { notIn: ['cancelled', 'completed', 'shipped'] },
    paymentStatus: 'paid', omsStatus: 'FULFILLMENT_PENDING',
  });
  assert.deepEqual(pending, { shipment: { status: 'pending', order: { is: eligible } } });
  assert.equal(entityType, 'hq_purchase_progress');
  assert.deepEqual(newest, [{ createdAt: 'desc' }, { id: 'desc' }]);
  assert.deepEqual(await loadSupplyPriority(fixture([])), new Map());
});

test('同商品多規格、多明細或拆單只計一次，另一商品可計同一訂單', async () => {
  const rows = [item('1', 'A', 'first'), item('2', 'A', 'first'), item('3', 'A', 'second'),
    item('4', 'B', 'first', ''), item('5', 'C', null)];
  assert.deepEqual(await loadSupplyPriority(fixture(rows)), new Map([['A', 2], ['B', 1]]));
  assert.deepEqual(await loadSupplyPriority(fixture(rows, [[rows[0], 'received'], [rows[2], 'skip']])),
    new Map([['A', 1], ['B', 1]]));
});

test('依各供貨流程的最新進度排除已處理，退回、改模式或改數量後重新列入', async () => {
  const direct = item('1', 'A', 'one', 'direct');
  const make = item('2', 'B', 'one', 'make');
  const stock = item('3', 'C', 'two', 'stock');
  const order = item('4', 'D', 'two');
  const logs: [Item, string][] = [[direct, 'dispatched'], [make, 'made'], [stock, 'skip'], [order, 'received']];
  const rows = [direct, make, stock, order];
  assert.deepEqual(await loadSupplyPriority(fixture(rows, logs)), new Map());
  const changed = [direct, item('2', 'B', 'one', 'order'), stock, { ...order, quantity: 21 }];
  const db = fixture(changed, [[direct, 'notified'], ...logs, [stock, 'needed']]);
  assert.deepEqual(await loadSupplyPriority(db), new Map([['A', 1], ['B', 1], ['D', 1]]));
});
