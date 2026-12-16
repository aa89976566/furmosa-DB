import assert from 'node:assert/strict';
import test from 'node:test';
import { vendorJournalId } from '../vendor-batch-store';
import { loadReceivingWork } from '../vendor-receiving-work';

const vendorId = 'vendor-1', number = 'BH-1', document = 'SLIP-1';
const batchId = vendorJournalId(vendorId, 'order', number);
const href = '/inventory/supply?tab=vendors&vendor=' + vendorId + '#batch-' + batchId;
const stock = [
  { productId: 'meat', name: '肉乾', unit: 'g', quantity: 1000 },
  { productId: 'can', name: '罐頭', unit: '罐', quantity: 12 },
];

function fixture({ role = 'warehouse', shipped = [1000, 12], received = [1000, 12], posted = [800, 12],
  status = 'pending_receipt', direct = false, corrupt = false, earlierOrders = 0, stuck = false } = {}) {
  const items = stock.map(item => ({ ...item, rule: { unit: item.unit, minimum: 1, step: 1, packGrams: null } }));
  const lines = stock.map(({ productId }, i) => ({ productId, shipped: shipped[i], received: received[i] }));
  const order = { kind: 'order', number, direct, orderUrl: null, dispatchUrl: null, items };
  const delivery = { kind: 'delivery', batchId, parent: batchId, document, url: null, lines };
  const base = { entityId: vendorId, entityType: 'hq_vendor_batch', createdAt: new Date() };
  const logs = [
    { ...base, id: vendorJournalId(vendorId, 'delivery', document), metadataJson: corrupt ? '{' : JSON.stringify(delivery) },
    { ...base, id: batchId, metadataJson: JSON.stringify(order) },
  ];
  for (let i = 0; i < earlierOrders; i++) {
    const earlier = 'OLD-' + i;
    logs.push({ ...base, id: vendorJournalId(vendorId, 'order', earlier),
      createdAt: new Date(base.createdAt.getTime() - i - 1), metadataJson: JSON.stringify({ ...order, number: earlier }) });
  }
  // Split a real parent and child across the page boundary.
  if (earlierOrders) logs.push(logs.splice(1, 1)[0]);
  const receipt = { id: 'r', purchaseOrderId: 'po', items: stock.map(({ productId }, i) => ({
    productId, sourceOrderItemId: 'line-' + i, quantityGrams: posted[i],
  })).filter(item => item.quantityGrams > 0) };
  const orders = status ? [{
    id: 'po', vendorId, supplierDocumentNumber: number, status, warehouseId: 'main',
    items: stock.map(({ productId, unit, quantity }, i) => ({ id: 'line-' + i, productId, unit, quantityGrams: quantity })),
    receipt: receipt.items.length ? receipt : null, receipts: receipt.items.length ? [receipt] : [],
  }] : [];
  let reads = 0;
  const table = <T extends { id: string }>(rows: T[]) => ({ findMany: async ({ take, cursor }: { take?: number; cursor?: { id: string } }) => {
    reads++;
    const start = cursor && !stuck ? rows.findIndex(row => row.id === cursor.id) + 1 : 0;
    return rows.slice(start, take ? start + take : undefined);
  } });
  const db = {
    user: { findUnique: async () => ({ role }) }, statusAuditLog: table(logs), purchaseOrder: table(orders),
    vendor: table([{ id: vendorId, name: '測試廠商', status: 'active' }]),
  };
  return { load: () => loadReceivingWork(db as never, 'u'), reads: () => reads };
}

async function action(options: Parameters<typeof fixture>[0]) {
  const work = await fixture(options).load();
  assert.ok(work && !work.incomplete);
  assert.equal(work.rows.length, 1);
  assert.equal(work.rows[0].number, number);
  assert.equal(work.rows[0].href, href);
  return work.rows[0].action;
}

test('唯讀與財務帳號不能藉 CC 分工讀取入庫工作', async () => {
  for (const role of ['inventory_reviewer', 'finance']) {
    const source = fixture({ role });
    assert.equal(await source.load(), null);
    assert.equal(source.reads(), 0);
  }
});

test('已點收但無對應採購單，先核對單據，不推算入庫量', async () => {
  const label = await action({ status: '' });
  assert.match(label, /核對原批次/);
  assert.doesNotMatch(label, /待入庫/);
});

test('部分入庫時舊、新關聯的同張收據只扣一次，單純寄出只待點收', async () => {
  const counted = await action({ role: 'admin' });
  assert.match(counted, /待入庫/);
  assert.doesNotMatch(counted, /待點收/);
  const shipped = await action({ received: [0, 0], posted: [0, 0] });
  assert.match(shipped, /待點收/);
  assert.doesNotMatch(shipped, /待入庫/);
});

test('同一批肉乾待入庫、罐頭待點收合為一列，連回原廠商批次', async () => {
  const label = await action({ received: [1000, 10], posted: [800, 10] });
  assert.match(label, /待入庫/);
  assert.match(label, /待點收/);
});

test('已作廢但有實收的單據留在 CC 提醒，不提示繼續點收或入庫', async () => {
  const label = await action({ status: 'cancelled', received: [800, 0], posted: [0, 0] });
  assert.match(label, /已作廢但有實收，請核對/);
  assert.doesNotMatch(label, /待入庫|待點收/);
});

test('全數入庫、未收就作廢和廠商直寄不列入主倉收貨工作', async () => {
  for (const options of [{ status: 'received', posted: [1000, 12] }, { status: 'cancelled', received: [0, 0], posted: [0, 0] },
    { direct: true, received: [0, 0], status: '' }]) {
    const work = await fixture(options).load();
    assert.ok(work && !work.incomplete);
    assert.deepEqual(work.rows, []);
  }
});

test('已入庫超過實收、已結案卻有差額，皆提示核對，不引導繼續入庫', async () => {
  for (const options of [{ received: [700, 12] }, { status: 'received' }]) {
    const label = await action(options);
    assert.match(label, /核對單據差異/);
    assert.doesNotMatch(label, /待入庫/);
  }
});

test('已寄、已收及已入庫同為 800 克，訂購 1000 克的採購單不應結案', async () => {
  const label = await action({ status: 'received', shipped: [800, 12], received: [800, 12] });
  assert.match(label, /核對單據差異/);
  assert.doesNotMatch(label, /待入庫|待點收/);
});

test('所有品項皆已足額入庫，採購單仍為待收貨時只提示核對', async () => {
  const label = await action({ status: 'pending_receipt', posted: [1000, 12] });
  assert.match(label, /核對單據差異/);
  assert.doesNotMatch(label, /待入庫|待點收/);
});

test('同一廠商超過千筆時繼續讀取，分頁失效時警示，不能誤報零工作', async () => {
  assert.match(await action({ earlierOrders: 998 }), /待入庫/);
  const source = fixture({ earlierOrders: 999 });
  assert.match((await source.load())!.rows[0].action, /待入庫/);
  assert.equal(source.reads(), 4);
  const work = await fixture({ earlierOrders: 999, stuck: true }).load();
  assert.equal(work?.incomplete, true);
  assert.deepEqual(work.rows, []);
});

test('損壞的寄貨紀錄必須警示，不能顯示零待辦', async () => {
  const work = await fixture({ corrupt: true }).load();
  assert.equal(work?.incomplete, true);
});
