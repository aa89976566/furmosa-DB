import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { purchaseLineReceived } from './purchase-presentation';
import { batchMeasure, VendorBatchError, type VendorBatch } from './vendor-batches';
import { loadVendorBatches, vendorJournalId } from './vendor-batch-store';
import { batchStockSelection, vendorBatchPrefill } from './vendor-batch-prefill';
import type { PartialReceiptLine } from './partial-receipt';

type Db = Pick<Prisma.TransactionClient, 'user' | 'product' | 'vendor' | 'purchaseReceipt' | 'purchaseOrder' | 'statusAuditLog'>;
type Receipt = Parameters<typeof purchaseLineReceived>[2][number];
type Order = {
  id: string; vendorId: string | null; supplierDocumentNumber: string | null; warehouseId: string;
  items: { id: string; productId: string; quantityGrams: number; unit: string }[];
  receipt: Receipt | null; receipts: Receipt[];
};
const linkType = 'hq_vendor_batch_order';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const linkId = (id: string) => hash([linkType, id]);
const mismatch = '採購單與叫貨批次的廠商、單號、品項或單位不一致，請先核對。';
const stale = '點收或入庫紀錄已變更，請核對最新數量後再確認。';
const stop = (message: string): never => { throw new VendorBatchError(message); };

// Counted in the supplier journal, posted in the purchase ledger. Never use shipped as received.
export function batchReceiptPlan(batch: VendorBatch, order: Order) {
  if (batch.direct) stop('廠商直寄不入庫。');
  if (order.vendorId !== batch.vendorId || order.supplierDocumentNumber !== batch.number ||
      !order.items.length || order.items.length !== batch.items.length ||
      new Set(order.items.map(i => i.productId)).size !== order.items.length) stop(mismatch);
  const receipts = [...new Map([...(order.receipt ? [order.receipt] : []), ...order.receipts].map(r => [r.id, r])).values()];
  for (const receipt of receipts) {
    for (const row of receipt.items) {
      const match = order.items.find(x => x.productId === row.productId);
      if (!match || (row.sourceOrderItemId ? row.sourceOrderItemId !== match.id : receipt.purchaseOrderId !== order.id) ||
        !Number.isSafeInteger(row.quantityGrams) || row.quantityGrams < 1) stop('既有進貨紀錄無法逐項核對，請停止入庫。');
    }
  }
  const lines = order.items.map(item => {
    const source = batch.items.find(line => line.productId === item.productId);
    if (!source) throw new VendorBatchError(mismatch);
    const measure = batchMeasure(source);
    if (measure.unit !== item.unit || measure.quantity !== item.quantityGrams ||
      !Number.isSafeInteger(source.received) || !Number.isSafeInteger(source.shipped) ||
      source.received < 0 || source.received > source.shipped || source.shipped > measure.quantity) stop(mismatch);
    const posted = purchaseLineReceived(order.id, item, receipts);
    if (posted > source.received) stop('已入庫量高於叫貨批次的實收量，請先核對原紀錄，勿重複入庫。');
    return { lineId: item.id, productId: item.productId, unit: item.unit, ordered: measure.quantity,
      counted: source.received, posted, quantityGrams: source.received - posted };
  });
  const version = hash([batch.id, batch.revision, order.id, order.warehouseId,
    [...lines].sort((a, b) => a.lineId.localeCompare(b.lineId))]);
  return { batchId: batch.id, number: batch.number, vendorId: batch.vendorId, version, lines };
}
export type BatchReceiptPlan = ReturnType<typeof batchReceiptPlan>;

// Both read-only views reconcile the same quantities. Never fetch costs for reminders.
const progressReceipt = { select: { id: true, purchaseOrderId: true, items: {
  select: { sourceOrderItemId: true, productId: true, quantityGrams: true },
} } } as const;
export const batchProgressSelect = {
  id: true, status: true, vendorId: true, warehouseId: true, supplierDocumentNumber: true,
  items: { select: { id: true, productId: true, unit: true, quantityGrams: true } },
  receipt: progressReceipt, receipts: progressReceipt,
} as const;

export function batchProgressLines(batch: VendorBatch, order: Order & { status: string }) {
  const { lines } = batchReceiptPlan(batch, order);
  const complete = lines.every(line => line.posted === line.ordered);
  if ((order.status === 'received' && !complete) || (order.status === 'pending_receipt' && complete)) stop(mismatch);
  return lines;
}

export function verifyBatchSubmission(plan: BatchReceiptPlan | null, version: string | undefined, lines: PartialReceiptLine[]) {
  if (!plan) {
    if (version) stop(stale);
    return;
  }
  const expected = plan.lines.filter(item => item.quantityGrams > 0);
  if (!expected.length || version !== plan.version || expected.length !== lines.length ||
    expected.some(x => !lines.some(y => x.lineId === y.lineId && x.quantityGrams === y.quantityGrams))) stop(stale);
}

async function assertNoOtherReceipt(db: Db, order: Order, batch: VendorBatch) {
  const keys = new Set([batch.number, ...batch.events.map(e => e.document)].map(n => n.trim().normalize('NFKC').toUpperCase()));
  // Older direct receipts may retain full-width and mixed-case document numbers.
  const receipts = await db.purchaseReceipt.findMany({
    where: { vendorId: batch.vendorId, supplierDocumentNumber: { not: null } },
    select: { supplierDocumentNumber: true, sourceOrderId: true, purchaseOrderId: true },
  });
  if (receipts.some(r => r.sourceOrderId !== order.id && r.purchaseOrderId !== order.id &&
    keys.has((r.supplierDocumentNumber ?? '').trim().normalize('NFKC').toUpperCase()))) {
    stop('相同批號或寄貨單號已有其他進貨紀錄，請先核對，勿重複入庫。');
  }
}

// A new order and its immutable source link commit together. Older orders may be matched
// only by the exact supplier + document, all product IDs, converted units and ordered counts.
export async function loadBatchReceipt(db: Db, order: Order, actorId: string, creating?: { batchId?: string }) {
  const link = creating ? null : await db.statusAuditLog.findUnique({
    where: { id: linkId(order.id) }, select: { entityType: true, entityId: true, metadataJson: true },
  });
  const { vendorId, supplierDocumentNumber: number } = order;
  if (!vendorId || !number) {
    if (link || creating?.batchId) stop(mismatch);
    return null;
  }
  const id = vendorJournalId(vendorId, 'order', number);
  if (link && (link.entityType !== linkType || link.entityId !== order.id ||
    link.metadataJson !== JSON.stringify({ vendorId, batchId: id }))) stop(mismatch);
  if (creating?.batchId && creating.batchId !== id) stop(mismatch);
  if (!link && !creating?.batchId) {
    const matched = await db.statusAuditLog.findUnique({ where: { id }, select: { id: true } });
    if (!matched) {
      await checkDirectDocument(db, vendorId, number);
      return null;
    }
    if (creating) stop('此單號屬於叫貨批次，請由「合併叫貨」開啟原批次。');
  }
  const actor = await db.user.findUnique({ where: { id: actorId }, select: { role: true } });
  if (!actor || !['admin', 'warehouse'].includes(actor.role)) throw new VendorBatchError('請由管理員或倉管核對叫貨批次並入庫。');
  const batch = (await loadVendorBatches(db, vendorId)).find(b => b.id === id);
  if (!batch) throw new VendorBatchError(mismatch);
  const plan = batchReceiptPlan(batch, order);
  const active = await db.vendor.findFirst({ where: { id: vendorId, status: 'active' }, select: { id: true } });
  if (!active) stop('廠商已停用，請先核對。');
  const products = await db.product.findMany({
    where: {
      id: { in: batch.items.map(x => x.productId) }, vendorId, status: 'active', productCategory: 'STANDARD',
    },
    select: { ...batchStockSelection, id: true, sku: true, unit: true, notes: true, vendorId: true },
  });
  const checked = vendorBatchPrefill(batch, products);
  if ('error' in checked) stop(checked.error);
  await assertNoOtherReceipt(db, order, batch);
  if (creating) {
    const duplicate = await db.purchaseOrder.findFirst({
      where: { vendorId, id: { not: order.id }, supplierDocumentNumber: { equals: number, mode: 'insensitive' } },
      select: { id: true },
    });
    if (duplicate) stop('已有同批號採購單，請核對原單。');
    await db.statusAuditLog.create({ data: {
      id: linkId(order.id), entityType: linkType, entityId: order.id, actorType: actor.role, actorId,
      newStatus: 'linked', metadataJson: JSON.stringify({ vendorId, batchId: batch.id }),
    } });
  }
  return { ...plan, legacy: !creating && !link };
}

// A second "direct receipt" with a known batch/slip number would bypass its recorded counts.
export async function checkDirectDocument(db: Pick<Db, 'statusAuditLog'>, vendorId: string | null, number: string | null) {
  if (!vendorId || !number) return;
  const ids = [vendorJournalId(vendorId, 'order', number), vendorJournalId(vendorId, 'delivery', number)];
  if (await db.statusAuditLog.findFirst({ where: { id: { in: ids } }, select: { id: true } })) {
    stop('此單號已登記在合併叫貨，請從原批次核對採購入庫。');
  }
}
