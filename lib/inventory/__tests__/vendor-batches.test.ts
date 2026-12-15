import test from 'node:test';
import assert from 'node:assert/strict';
import { applyDelivery, batchMeasure, vendorQuantityIssue } from '../vendor-batches';
import { loadVendorBatches, saveVendorBatch } from '../vendor-batch-store';
import { withPurchaseRule, type PurchaseRule } from '../purchase-rule';

const carton: PurchaseRule = { unit: '箱', minimum: 2, step: 2, packGrams: null, contents: { unit: '瓶', quantity: 12 } };
const bag: PurchaseRule = { unit: '袋', minimum: 1, step: null, packGrams: 500 };
const sheet = 'https://docs.google.com/spreadsheets/d/example/edit';
const date = new Date('2026-01-01T10:00:00Z');

function fixture() {
  const vendor = { status: 'active', notes: '[HQ訂貨表] ' + sheet + '#gid=1\n[HQ寄貨明細表] ' + sheet + '#gid=2\n內部資料' };
  const products = [
    { id: 'a', name: '飲品', sku: 'A', notes: withPurchaseRule('[HQ供貨] stock', carton), updatedAt: date },
    { id: 'b', name: '肉乾', sku: 'B', notes: withPurchaseRule('[HQ供貨] order', bag), updatedAt: date },
  ];
  const rows: Array<{id: string; entityType: string; entityId: string; metadataJson: string; createdAt: Date; newStatus: string}> = [];
  const user = { role: 'warehouse' };
  // No stock, shipment or customer tables exposed. Any attempt to update them fails this test.
  const statusAuditLog = {
    create: ({data}: {data: typeof rows[number]}) => {
      if (rows.some(row => row.id === data.id)) throw new Error('duplicate key');
      const createdAt = new Date(date.getTime() + rows.length);
      rows.unshift({ ...data, createdAt });
      return { createdAt };
    },
    findMany: ({where}: {where: {entityType:string; entityId:string}}) => rows.filter(row =>
      row.entityId === where.entityId && row.entityType === where.entityType),
  };
  const db = {
    statusAuditLog,
    $transaction: (fn: (tx: object) => unknown, options: { isolationLevel: string }) => {
      assert.equal(options.isolationLevel, 'Serializable');
      return fn({
        user: { findUnique: () => user }, vendor: { findUnique: () => vendor }, statusAuditLog,
        product: { findMany: ({where, select}: { where: Record<string,unknown>; select: Record<string,boolean> }) => {
          assert.equal(where.vendorId, 'supplier');
          assert.equal(where.productCategory, 'STANDARD');
          assert.equal(where.status, 'active');
          assert.equal(select.cost, undefined);
          return products;
        } },
      });
    },
  };
  return {
    vendor, products, rows, user,
    load: (id = 'supplier') => loadVendorBatches(db as never, id),
    order: (data: FormData) => saveVendorBatch(db as never, 'actor', data, 'order'),
    record: (data: FormData) => saveVendorBatch(db as never, 'actor', data, 'delivery'),
  };
}

function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  data.set('vendorId', 'supplier');
  for (const [key, values] of Object.entries(fields)) {
    for (const value of [values].flat()) data.append(key, value);
  }
  return data;
}
const order = (number = 'PO-1') => form({
  number, direct: '0', productId: ['a','b'], unit: ['箱','袋'], quantity: ['2','1'],
  version: [date.toISOString(),date.toISOString()],
});
const record = (batch: { id: string; revision: string }, document: string, shipped: string[], received: string[]) =>
  form({ batchId: batch.id, revision: batch.revision, document, productId: ['a','b'], shipped, received });

test('最低量與加訂量在進貨單位檢查，收貨換算成最小單位', () => {
  for (const n of [0, -1, 0.5, 1, 3, 5, NaN, Number.MAX_SAFE_INTEGER, 2147483646]) assert.ok(vendorQuantityIssue(carton, n));
  assert.equal(vendorQuantityIssue(carton, 4), null);
  assert.equal(vendorQuantityIssue({ ...carton, minimum: 3 }, 5), null);
  assert.ok(vendorQuantityIssue({ ...carton, minimum: null }, 3));
  assert.ok(vendorQuantityIssue(bag, 2));
  assert.equal(vendorQuantityIssue({ ...bag, minimum: null }, 2), null);
  const item = { productId: 'A', name: '飲品', unit: '箱', quantity: 2, shipped: 0, received: 0 };
  assert.deepEqual(batchMeasure(item), { unit: '箱', quantity: 2 });
  assert.deepEqual(batchMeasure({ ...item, rule: carton }), { unit: '瓶', quantity: 24 });
  assert.throws(() => batchMeasure({ ...item, rule: carton, quantity: 2147483647 }));
  assert.throws(() => applyDelivery([item], false, [{ productId: 'A', shipped: 3, received: 0 }]));
});

test('批號與單號分開防重，按批保存原表、明細表、原品項、單位並追蹤短缺', async () => {
  const f = fixture();
  const data = order();
  data.set('sku', '不可採用的瀏覽器值');
  data.set('customer', '私密資訊');
  data.set('cost', '私密成本');
  const batch = await f.order(data);
  assert.deepEqual(batch.items.map(x => x.sku), ['A', 'B']);
  assert.equal(batch.orderUrl, sheet + '#gid=1');
  assert.equal(batch.dispatchUrl, sheet + '#gid=2');
  assert.doesNotMatch(f.rows[0].metadataJson, /私密|內部資料/);
  await assert.rejects(f.order(order('Ｐｏ-１')), /duplicate key/);
  assert.deepEqual(await f.load('other'), []);
  const second = await f.order(order('PO-2'));
  assert.deepEqual((await f.load()).map(b => b.number), ['PO-2','PO-1']);
  f.vendor.notes = '';
  f.products.splice(0);
  const slip = record(batch, 'PO-1', ['24','500'], ['20','300']);
  slip.set('url', sheet + '?usp=sharing#gid=3');
  const first = await f.record(slip);
  assert.equal(first.events[0].url, sheet + '#gid=3');
  assert.equal(f.rows[0].newStatus, 'partially_received');
  assert.deepEqual(first.items.map(item => batchMeasure(item).quantity - item.received), [4,200]);
  assert.deepEqual((await f.load())[1], first);
  await assert.rejects(f.record(slip), /已更新/);
  await assert.rejects(f.record(record(first, 'PO-1', ['',''], ['1',''])), /duplicate key/);
  await assert.rejects(f.record(record(second, 'PO-1', ['1',''], ['',''])), /duplicate key/);
  f.vendor.status = 'inactive';
  const complete = await f.record(record(first, '收-2', ['',''], ['4','200']));
  assert.equal(f.rows[0].newStatus,'received');
  assert.equal(complete.events[1].url, sheet + '#gid=2');
  assert.deepEqual((await f.load())[1], complete);
  assert.equal(f.rows.length, 4);
  await assert.rejects(f.order(order('PO-3')), /停用/);
  f.rows.shift();
  f.rows[0].metadataJson = 'broken';
  await assert.rejects(f.load(), /紀錄不完整/);
});

test('新版批次保存當時的商品編號，舊版無編號仍可續收', async () => {
  const f = fixture();
  Object.assign(f.products[0], { sourceSku: 'FD-11' });
  const batch = await f.order(order());
  f.products[0].sku = 'A2';
  assert.equal((await f.load())[0].items[0].sourceSku, 'FD-11');
  assert.equal((await f.load())[0].items[0].sku, 'A');
  const previous = JSON.parse(f.rows[0].metadataJson);
  for (const item of previous.items) { delete item.sku; delete item.sourceSku; }
  f.rows[0].metadataJson = JSON.stringify(previous);
  const saved = await f.record(record(batch, 'S-1', ['1',''], ['1','']));
  assert.equal(saved.items[0].sku, undefined);
  assert.equal(saved.items[0].received, 1);
});

test('不接受錯廠、停用商品、舊版本、變更單位、跨寄送方式或變造單據', async () => {
  const f = fixture();
  for (const [key, value] of [['direct','1'],['direct','invalid'],['dispatchUrl','https://example.org'],['number','bad\nref']]) {
    const data = order();
    data.set(key, value);
    await assert.rejects(f.order(data));
  }
  for (const [key, value] of [['quantity','-1'],['quantity','3'],['version','stale'],['unit','瓶'],['productId','foreign'],['productId','b']]) {
    const data = order();
    const last = String(data.getAll(key)[1]);
    data.set(key, value); data.append(key,last);
    await assert.rejects(f.order(data));
  }
  for (const note of ['[HQ供貨] order','[HQ供貨] direct','[HQ供貨] make','']) {
    f.products[0].notes = note === '[HQ供貨] order' ? note : withPurchaseRule(note,carton);
    await assert.rejects(f.order(order()));
  }
  assert.equal(f.rows.length,0);
});

test('直寄可分次寄出，不能登記實收；無權限者不能建立或追加', async () => {
  const f = fixture();
  f.user.role = 'inventory_reviewer';
  await assert.rejects(f.order(order()), /權限/);
  f.user.role = 'admin';
  for (const product of f.products) product.notes = product.notes.replace(/\[HQ供貨\] \w+/, '[HQ供貨] direct');
  const data = order();
  data.set('direct','1');
  data.set('dispatchUrl', sheet + '#gid=9');
  const batch = await f.order(data);
  assert.equal(batch.dispatchUrl, sheet + '#gid=9');
  await assert.rejects(f.record(record(batch, '1', ['2',''], ['1',''])), /直寄/);
  await assert.rejects(f.record(record(batch, '1', ['25',''], ['',''])), /超過叫貨/);
  await assert.rejects(f.record(record(batch, '1', ['',''], ['',''])), /本次新增/);
  const part = await f.record(record(batch, '1', ['12',''], ['','']));
  assert.equal(f.rows[0].newStatus,'dispatch_pending');
  const dispatch = record(part, '2', ['12','500'], ['','']);
  f.user.role = 'finance';
  await assert.rejects(f.record(dispatch), /權限/);
  f.user.role = 'warehouse';
  await f.record(dispatch);
  assert.equal(f.rows[0].newStatus,'dispatched');
  assert.equal(f.rows.length,3);
});

test('已發未收才可單獨續收，異常、跨廠、重複品項不影響原進度', async () => {
  const f = fixture();
  const batch = await f.order(order());
  await assert.rejects(f.record(record(batch,'1',['2',''],['3',''])), /超過已寄出/);
  const sent = await f.record(record(batch,'1',['10',''],['','']));
  const bad = record(sent,'2',['',''],['1','']);
  bad.set('vendorId','other');
  await assert.rejects(f.record(bad));
  bad.set('vendorId','supplier');
  bad.set('url','https://example.org/');
  await assert.rejects(f.record(bad));
  bad.delete('url');
  bad.set('productId','b'); bad.append('productId','b');
  await assert.rejects(f.record(bad));
  await assert.rejects(f.record(record(sent,'2',['',''],['10','1'])), /超過已寄出/);
  assert.deepEqual(await f.load(), [sent]);
});

test('不截斷舊批次，原進貨單位與數量損壞時拒絕顯示不完整的批次', async () => {
  const f = fixture();
  await assert.rejects(f.load(''), /供應商/);
  const first = await f.order(order('最早'));
  for (let i = 0; i < 101; i++) await f.order(order('批-' + i));
  const delivery = await f.record(record(first, '寄貨-1', ['1',''], ['1','']));
  const history = await f.load();
  assert.equal(history.length, 102);
  assert.deepEqual(history[history.length - 1], delivery);
  const oldest = f.rows[f.rows.length - 1];
  const content = JSON.parse(oldest.metadataJson);
  content.items[0].unit = '瓶';
  oldest.metadataJson = JSON.stringify(content);
  await assert.rejects(f.load(), /紀錄不完整/);
});
