import assert from 'node:assert/strict';
import test from 'node:test';
import { batchReceiptPlan, checkDirectDocument, loadBatchReceipt, verifyBatchSubmission } from '../vendor-batch-receipt';
import { vendorJournalId } from '../vendor-batch-store';
import { VendorBatchError, type VendorBatch } from '../vendor-batches';

const bag = { productId: 'a', name: '雞肉乾', unit: '袋', quantity: 2, shipped: 1000, received: 800,
  rule: { unit: '袋', minimum: 2, step: 1, packGrams: 500 } };
const box = { productId: 'b', name: '潔牙水', unit: '箱', quantity: 2, shipped: 24, received: 12,
  rule: { unit: '箱', minimum: 1, step: 1, packGrams: null, contents: { unit: '瓶', quantity: 12 } } };
const batch: VendorBatch = { id: vendorJournalId('v', 'order', 'PO-1'), number: 'PO-1', revision: 'v1',
  created: '2026-12-01', orderUrl: null, dispatchUrl: null, direct: false, vendorId: 'v', events: [], items: [box, bag] };
const grams = { id: 'l1', productId: 'a', quantityGrams: 1000, unit: 'g' };
const bottles = { id: 'l2', productId: 'b', quantityGrams: 24, unit: '瓶' };
const legacy = { id: 'r1', purchaseOrderId: 'po', items: [{ productId: 'a', quantityGrams: 300, sourceOrderItemId: null }] };
const partial = { id: 'r2', purchaseOrderId: null, items: [
  { productId: 'a', quantityGrams: 250, sourceOrderItemId: 'l1' },
  { productId: 'b', quantityGrams: 12, sourceOrderItemId: 'l2' },
] };
const order = { id: 'po', vendorId: 'v', supplierDocumentNumber: 'PO-1', warehouseId: 'w',
  items: [grams, bottles], receipt: legacy, receipts: [legacy, partial] };

test('依品項換算袋和箱，跨新舊收貨紀錄去重，只帶入已點收的差額', () => {
  const plan = batchReceiptPlan(batch, order);
  assert.deepEqual(plan.lines, [
    { lineId: 'l1', productId: 'a', unit: 'g', ordered: 1000, counted: 800, posted: 550, quantityGrams: 250 },
    { lineId: 'l2', productId: 'b', unit: '瓶', ordered: 24, counted: 12, posted: 12, quantityGrams: 0 },
  ]);
  verifyBatchSubmission(plan, plan.version, [{ lineId: 'l1', quantityGrams: 250 }]);
  const caughtUp = batchReceiptPlan({ ...batch, items: [box, { ...bag, received: 550 }] }, order);
  assert.throws(() => verifyBatchSubmission(caughtUp, caughtUp.version, []), VendorBatchError);
});

test('拒絕漏項、竄改數量、重複品項、錯誤版本及已失效的批次連結', () => {
  const plan = batchReceiptPlan(batch, order);
  const line = { lineId: 'l1', quantityGrams: 250 };
  for (const lines of [[], [line, line], [{ ...line, quantityGrams: 251 }], [{ ...line, lineId: 'l2' }]]) {
    assert.throws(() => verifyBatchSubmission(plan, plan.version, lines), VendorBatchError);
  }
  for (const version of [undefined, batchReceiptPlan({ ...batch, revision: 'v2' }, order).version,
    batchReceiptPlan(batch, { ...order, warehouseId: 'other' }).version]) {
    assert.throws(() => verifyBatchSubmission(plan, version, [line]), VendorBatchError);
  }
  assert.throws(() => verifyBatchSubmission(null, plan.version, [line]), VendorBatchError);
  verifyBatchSubmission(null, undefined, [line]);
});

test('廠商直寄、實收超過寄出、寄出超量或已入庫超過點收量皆停止', () => {
  assert.throws(() => batchReceiptPlan({ ...batch, direct: true }, order), /直寄/);
  for (const changed of [{ shipped: 799 }, { shipped: 1001 }, { received: 549 }, { received: 800.5 }]) {
    assert.throws(() => batchReceiptPlan({ ...batch, items: [box, { ...bag, ...changed }] }, order), VendorBatchError);
  }
});

test('廠商、單號、品項、單位或任一歷史收貨列無法對應時整批停止', () => {
  for (const changed of [
    { vendorId: 'else' }, { supplierDocumentNumber: 'PO-2' }, { items: [grams, grams] }, { items: [grams] },
    { items: [grams, { ...bottles, productId: 'c' }] }, { items: [grams, { ...bottles, unit: '箱' }] },
    { items: [grams, { ...bottles, quantityGrams: 23 }] },
    { receipts: [{ ...legacy, id: 'wrong', purchaseOrderId: 'another' }] },
    { receipts: [{ ...partial, items: [{ ...partial.items[0], sourceOrderItemId: 'l2' }] }] },
  ]) assert.throws(() => batchReceiptPlan(batch, { ...order, ...changed }), VendorBatchError);
});

test('建立批次採購單須符合來源，財務角色不可代替倉管核對', async () => {
  const db = { user: { findUnique: async () => ({ role: 'finance' }) } } as unknown as Parameters<typeof loadBatchReceipt>[0];
  await assert.rejects(loadBatchReceipt(db, order, 'u', { batchId: 'wrong' }), /不一致/);
  await assert.rejects(loadBatchReceipt(db, order, 'u', { batchId: batch.id }), /管理員或倉管/);
});

test('獨立進貨不可重用同一廠商的叫貨或寄貨單號，含全形、大小寫和空白', async () => {
  const keys = [batch.id, vendorJournalId('v', 'delivery', 'SHIP-5')];
  const db = { statusAuditLog: {
    findFirst: async ({ where }: { where: { id: { in: string[] } } }) => keys.find(k => where.id.in.includes(k)),
  } } as unknown as Parameters<typeof checkDirectDocument>[0];
  for (const number of [' po-1 ', 'ｓＨＩＰ-５']) {
    await assert.rejects(checkDirectDocument(db, 'v', number), VendorBatchError);
    await checkDirectDocument(db, 'another', number);
  }
});
