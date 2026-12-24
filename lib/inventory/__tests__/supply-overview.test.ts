import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { canViewSupply, inventoryPackEstimates, inventoryStockState, type InventoryRow } from '../workbench';

const row: InventoryRow = {
  id: 'internal-id', name: '試用品', sku: 'SHOP', hqSku: 'HQ', productCode: 'PUBLIC',
  vendorId: null, vendorName: '', category: 'treats', unit: 'g', quantity: 0, reorderPoint: 100,
  canCount: true, version: null, otherWarehouses: [], priceTiers: [{ unit: 'g', weightGrams: 10, unitQty: 1 }],
};

test('non-stock modes never trigger shortage, setup or packing estimates, but negative balances remain urgent', () => {
  for (const supplyMode of ['order', 'direct', 'make'] as const) {
    const item = { ...row, supplyMode };
    assert.equal(inventoryStockState({ ...item, quantity: null, canCount: false, unit: null }), 'non_stock');
    for (const quantity of [0, 50, 200]) {
      assert.equal(inventoryStockState({ ...item, quantity }), 'non_stock');
      assert.deepEqual(inventoryPackEstimates({ ...item, quantity }), []);
    }
    assert.equal(inventoryStockState({ ...item, quantity: -3 }), 'negative');
  }
  for (const supplyMode of ['stock', 'unknown', undefined] as const) {
    const item = { ...row, supplyMode };
    assert.equal(inventoryStockState(item), 'zero');
    assert.equal(inventoryStockState({ ...item, quantity: 50 }), 'low');
    assert.equal(inventoryStockState({ ...item, quantity: null, canCount: false }), 'needs_setup');
  }
});

test('supply links require a supply role, independent of count permission', () => {
  for (const role of ['admin', 'warehouse', 'inventory_reviewer']) assert.ok(canViewSupply(role));
  for (const role of ['finance', 'sales', null, undefined]) assert.ok(!canViewSupply(role));
});

test('overview renders original balances, links by internal ID and never sends notes to clients or reorder alerts', async () => {
  const require = createRequire(import.meta.url);
  const internal = Module as typeof Module & { _load: (...args: any[]) => any };
  const originalLoad = internal._load;
  const React = require('react');
  Object.assign(globalThis, { React });
  const { renderToStaticMarkup } = require('react-dom/server');
  let role = 'warehouse';
  const products = ['order', 'direct', 'make', 'unknown', 'stock'].map((mode, i) => ({
    ...row, id: 'internal-' + mode, sku: 'HQ-' + i, productId: 'PUBLIC-' + i, cost: 2,
    status: 'active', productCategory: 'STANDARD', notes: 'PRIVATE\n[HQ供貨] ' + mode,
    merchantStocks: [], priceTiers: i === 2 ? [{ id: 'v', inventoryPolicy: 'variant', variantBalances: [], bundleComponents: [] }] : [],
    inventoryBalances: i === 3 ? [] : [{ unit: 'g', quantity: [37, -2, 0, 0, 15][i], warehouse: { code: 'WH-MAIN' }, updatedAt: new Date(), lastCountedAt: new Date() }],
  }));
  const empty = { findMany: async () => [], count: async () => 0, groupBy: async () => [], aggregate: async () => ({ _sum: {} }) };
  const prisma = {
    product: { findMany: async () => products }, purchaseOrder: empty, merchantStock: empty, shipment: empty,
    inventoryBalance: { findMany: async () => products.flatMap(product => product.inventoryBalances.map(balance =>
      ({ ...balance, id: product.id, productId: product.id, product }))) },
    order: empty, merchant: empty, customer: empty, settlement: empty, subscription: empty, subscriptionShipment: empty,
    task: empty, orderItem: empty,
  };
  internal._load = (request, ...rest) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === 'next/cache') return { unstable_cache: (fn: () => Promise<unknown>) => fn };
    if (request === '@/lib/prisma-retry') return { withDbRetry: (fn: () => Promise<unknown>) => fn() };
    if (request === '@/lib/dashboard-kpi-snapshot') return { readDashboardKpiSnapshot: async () => null, writeDashboardKpiSnapshot: async () => {} };
    if (request === '@/lib/jar-exchange/stats') return { getMonthJarExchangeKpis: async () => ({}) };
    if (request === '@/lib/auth') return { getCurrentUser: async () => ({ role }) };
    if (request === './load-outstanding-demand') return { loadOutstandingDemand: async () => ({ reserved: new Map(), complete: true }) };
    if (request === './load-made-to-order') return { loadMadeToOrderDemand: async () => [] };
    if (request === 'next/navigation') return { useRouter: () => ({}) };
    if (request === '@/components/layout/operation-tabs') return { OperationTabs: () => null };
    if (request === './quantity-actions' || request.endsWith('.css')) return {};
    return originalLoad.call(Module, request, ...rest);
  };
  try {
    const page = require('../../../app/(main)/inventory/page').default;
    const view = await page({ searchParams: Promise.resolve({}) });
    assert.doesNotMatch(JSON.stringify(view, (_, value) => React.isValidElement(value) ? value.props : value), /PRIVATE/);
    const html = renderToStaticMarkup(view);
    for (const item of products) assert.ok(html.includes('/inventory/supply?product=' + item.id));
    assert.match(html, /有餘量待核對/);
    assert.match(html, /負庫存待核對/);
    assert.match(html, />37</);
    assert.match(html, />-2</);
    role = 'finance';
    const restricted = renderToStaticMarkup(await page({ searchParams: Promise.resolve({}) }));
    assert.doesNotMatch(restricted, /查貨源/);
    const { loadDashboardProcurement } = require('../load-dashboard-procurement');
    const data = await loadDashboardProcurement();
    assert.deepEqual(data.reorderAlerts.orderNow.map((item: InventoryRow) => item.id), ['internal-stock']);
    assert.deepEqual(data.reorderAlerts.stocktake.map((item: InventoryRow) => item.id), ['internal-unknown']);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
    const { getDashboardData } = require('../../../features/dashboard/queries');
    const dashboard = await getDashboardData();
    assert.equal(dashboard.kpis.inventoryValue, (37 - 2 + 15) * 2);
    assert.equal(dashboard.kpis.lowStockCount, 2);
    assert.deepEqual(dashboard.lowStockBalances.map((item: InventoryRow) => item.id), ['internal-stock']);
    assert.doesNotMatch(JSON.stringify(dashboard), /PRIVATE/);
  } finally {
    internal._load = originalLoad;
  }
});
