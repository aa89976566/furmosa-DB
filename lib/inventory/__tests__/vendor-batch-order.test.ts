import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { loadVendorBatchOrder } from '../vendor-batch-order';
import { formatTaipeiCalendarDate } from '../purchase-orders';

const actor = { userId: 'u', role: 'warehouse' };
const vendorId = 'v';
const number = 'PO-1';
const batchId = createHash('sha256').update(JSON.stringify(['hq_vendor_batch', vendorId, 'order', number])).digest('hex');
const items = Array.from({ length: 9 }, (_, i) => ({
  productId: 'p' + i, name: '肉乾' + i, unit: '袋', quantity: 2,
  rule: { unit: '袋', minimum: 1, step: 1, packGrams: 500 },
}));

function fixture() {
  const state = { allowed: true, direct: false, order: false, receipt: false, otherVendor: false };
  const doc = ({ where }: { where: unknown }) => {
    assert.deepEqual(where, { vendorId_supplierDocumentNumber: { vendorId, supplierDocumentNumber: number } });
  };
  const db = {
    user: { findFirst: () => state.allowed ? { id: actor.userId } : null },
    statusAuditLog: { findMany: () => [{
      id: batchId, createdAt: new Date(), metadataJson: JSON.stringify({
        kind: 'order', number, direct: state.direct, orderUrl: null, dispatchUrl: null, items,
      }),
    }] },
    vendor: { findFirst: () => ({ name: '供應商甲' }) },
    warehouse: { findMany: () => [{ id: 'w', code: 'WH-MAIN', name: '主倉' }] },
    product: { findMany: ({ where }: { where: unknown }) => {
      assert.deepEqual(where, { id: { in: items.map(x => x.productId) }, vendorId, status: 'active', productCategory: 'STANDARD' });
      return items.map(({ productId, name }) => ({
        id: productId, name, sku: productId, unit: 'g', notes: '[HQ供貨] order', vendorId: state.otherVendor ? 'x' : vendorId,
      }));
    } },
    purchaseOrder: { findUnique: (query: { where: unknown }) => { doc(query); return state.order ? { id: 'o' } : null; } },
    purchaseReceipt: { findUnique: (query: { where: unknown }) => { doc(query); return state.receipt ? { id: 'r' } : null; } },
  };
  return { db, state, load: (role = 'warehouse') => loadVendorBatchOrder(db as never, { ...actor, role }, vendorId, batchId) };
}

test('驗證角色、直寄與廠商異動，重複批號優先開啟既有採購單或舊進貨單', async () => {
  const { state, load } = fixture();
  assert.ok('items' in await load('admin'));
  const denied = await load('finance');
  assert.ok('error' in denied);
  assert.match(denied.error, /只有管理員或倉管.*登出再登入/);
  state.allowed = false;
  assert.ok('error' in await load());
  state.allowed = true;
  state.direct = true;
  assert.ok('error' in await load());
  state.direct = false;
  state.otherVendor = true;
  assert.ok('error' in await load());
  state.receipt = true;
  assert.deepEqual(await load(), { existing: '/inventory/purchases/r' });
  state.order = true;
  assert.deepEqual(await load(), { existing: '/inventory/purchase-orders/o' });
});

test('預填九項不截斷、不寫入，手動確認才建單，禁止改量、重送或跳過檢核', async () => {
  const { db, state } = fixture();
  const require = createRequire(import.meta.url);
  Object.assign(globalThis, { React: require('react') });
  const { renderToStaticMarkup } = require('react-dom/server');
  const created: Array<{ items: Array<{ quantityGrams: number; rawAmountCents: number }> }> = [];
  class Redirect extends Error {}
  const internal = Module as typeof Module & { _load: (...args: any[]) => any };
  const original = internal._load.bind(Module);
  internal._load = (request, ...rest) => {
    if (request === '@/lib/auth') return { getCurrentUser: async () => actor };
    if (request === '@/lib/prisma') return { prisma: db };
    if (request === 'next/navigation') return { redirect: (url: string) => { throw new Redirect(url); } };
    if (request === '@/lib/inventory/refresh-views') return { refreshInventoryViews: async () => {} };
    if (request === '@/lib/inventory/purchase-orders') return {
      formatTaipeiCalendarDate,
      createPurchaseOrder: (_: unknown, order: typeof created[number]) => { created.push(order); return { id: 'o' }; },
    };
    return original(request, ...rest);
  };
  let actions, page;
  try {
    actions = require('../../../app/(main)/inventory/purchase-orders/actions');
    page = require('../../../app/(main)/inventory/purchase-orders/new/page').default;
  } finally { internal._load = original; }

  const render = () => page({ searchParams: Promise.resolve({ vendor: vendorId, batch: batchId }) });
  const html = renderToStaticMarkup(await render());
  assert.equal(html.match(/name="rawAmount"/g)?.length, 9);
  assert.equal(html.match(/value="1000"/g)?.length, 9);
  assert.ok(html.includes('確認建立採購單') && html.includes(formatTaipeiCalendarDate(new Date())));
  assert.equal(created.length, 0);

  const submit = async (quantity = '1000', amount = '100') => {
    const data = new FormData();
    for (const [k,v] of Object.entries({ vendorId, supplierDocumentNumber: number, warehouseId: 'w', remindFromDate: '2026-01-05',
      shippingCost: '0', processingCost: '0', taxAmount: '0', packagingCost: '0', discountAmount: '0' })) data.set(k, v);
    for (const item of items) {
      data.append('productId', item.productId);
      data.append('quantityGrams', quantity);
      data.append('rawAmount', amount);
    }
    try {
      await actions.createBatchPurchaseOrder(vendorId, batchId, data);
      assert.fail('應轉往結果或錯誤頁');
    } catch (error) {
      if (error instanceof Redirect) return error.message;
      throw error;
    }
  };
  assert.match(await submit('1000', ''), /error=.*&vendor=v&batch=/);
  assert.match(await submit('1'), /error=.*&vendor=v&batch=/);
  state.otherVendor = true;
  assert.match(await submit(), /error=.*&vendor=v&batch=/);
  state.otherVendor = false;
  assert.equal(created.length, 0);
  assert.equal(await submit(), '/inventory/purchase-orders/o?created=1');
  assert.equal(created[0].items.length, 9);
  assert.ok(created[0].items.every(i => i.quantityGrams === 1000 && i.rawAmountCents === 10000));
  state.order = true;
  await submit();
  assert.equal(created.length, 1);
  await assert.rejects(render, new Redirect('/inventory/purchase-orders/o'));
});
