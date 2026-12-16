import { createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { readPurchaseRule } from './purchase-rule';
import { supplyMode } from './supply';
import { googleSheetUrl, readVendorSheets } from './vendor-sheets';
import { applyDelivery, batchMeasure, vendorQuantityIssue, VendorBatchError, type VendorBatch } from './vendor-batches';

const entityType = 'hq_vendor_batch';
const invalid = '叫貨紀錄不完整，請先核對原批次';
const conflict = '批次已更新或單號已登記，請重新整理核對後再操作';
const identifier = z.string().regex(/^[\w-]{1,128}$/);
const code = z.string().min(1).max(80).regex(/^[\p{L}\p{N} ._#()\/-]+$/u);
const count = z.number().int().min(0).max(2147483647);
const sheet = z.string().nullable().transform(url => googleSheetUrl(url || ''));
const entry = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('order'), number: code, direct: z.boolean(), orderUrl: sheet, dispatchUrl: sheet,
    items: z.array(z.object({
      productId: identifier, name: z.string(), sku: z.string().optional(), sourceSku: z.string().nullish(),
      unit: z.string(), quantity: count.positive(),
      rule: z.object({
        unit: z.string(), minimum: count.positive().nullable(), step: count.positive().nullable(),
        packGrams: count.positive().nullable(),
        contents: z.object({ unit: z.string(), quantity: count.positive() }).optional(),
      }),
    })).min(1).max(100),
  }),
  z.object({
    kind: z.literal('delivery'), batchId: identifier, parent: identifier, document: code, url: sheet,
    lines: z.array(z.object({ productId: identifier, shipped: count, received: count })).min(1).max(100),
  }),
]);
type Entry = z.infer<typeof entry>;
type Event = Extract<Entry, { kind: 'delivery' }>;

// Separate keys let a supplier reuse an order number on their first packing slip.
export function vendorJournalId(vendorId: string, kind: 'order' | 'delivery', number: string) {
  const normalized = number.trim().normalize('NFKC').toUpperCase();
  return createHash('sha256').update(JSON.stringify([entityType, vendorId, kind, normalized])).digest('hex');
}

function entryId(vendorId: string, value: Entry) {
  const number = value.kind === 'order' ? value.number : value.document;
  return vendorJournalId(vendorId, value.kind, number);
}

function openBatch(vendorId: string, id: string, date: string, value: Exclude<Entry, Event>): VendorBatch {
  if (new Set(value.items.map(item => item.productId)).size !== value.items.length ||
    value.items.some(item => item.unit !== item.rule.unit || vendorQuantityIssue(item.rule, item.quantity))) {
    throw new VendorBatchError(invalid);
  }
  return {
    vendorId, id, revision: id, created: date, number: value.number, direct: value.direct,
    orderUrl: value.orderUrl, dispatchUrl: value.dispatchUrl,
    items: value.items.map(item => ({ ...item, shipped: 0, received: 0 })), events: [],
  };
}

function append(batch: VendorBatch, value: Event, date: string, revision: string) {
  if (value.batchId !== batch.id || value.parent !== batch.revision) throw new VendorBatchError(conflict);
  batch.items = applyDelivery(batch.items, batch.direct, value.lines);
  batch.events.push({ date, document: value.document, url: value.url, lines: value.lines });
  batch.revision = revision;
}

// Follow explicit parent links, not timestamp order. Multiple dispatches can share a timestamp.
export async function loadVendorBatches(db: Pick<PrismaClient, 'statusAuditLog'>, vendorId: string): Promise<VendorBatch[]> {
  if (!identifier.safeParse(vendorId).success) throw new VendorBatchError('請選擇供應商');
  const rows = await db.statusAuditLog.findMany({
    where: { entityType, entityId: vendorId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, metadataJson: true, createdAt: true },
  });
  return replayVendorBatches(vendorId, rows);
}

export function replayVendorBatches(vendorId: string, rows: { id: string; metadataJson: string | null; createdAt: Date }[]): VendorBatch[] {
  if (!identifier.safeParse(vendorId).success) throw new VendorBatchError(invalid);
  const result: VendorBatch[] = [];
  const children = new Map<string, { event: Event; id: string; date: string }>();
  try {
    for (const row of rows) {
      const value = entry.parse(JSON.parse(row.metadataJson || ''));
      if (row.id !== entryId(vendorId, value)) throw new Error(invalid);
      const date = row.createdAt.toISOString();
      if (value.kind === 'order') result.push(openBatch(vendorId, row.id, date, value));
      else {
        if (children.has(value.parent)) throw new Error(invalid);
        children.set(value.parent, { event: value, id: row.id, date });
      }
    }
    for (const batch of result) {
      while (children.has(batch.revision)) {
        const { event, id, date } = children.get(batch.revision)!;
        children.delete(batch.revision);
        append(batch, event, date, id);
      }
    }
    if (children.size) throw new Error(invalid);
  } catch {
    // Never present a shortened history that could permit a duplicate registration.
    throw new VendorBatchError(invalid);
  }
  return result;
}

function readForm(data: FormData) {
  const bad = '請核對本次登記的欄位與商品';
  function values(key: string) {
    return data.getAll(key).map(value => {
      if (typeof value !== 'string') throw new VendorBatchError(bad);
      return value.trim();
    });
  }
  function field(key: string, optional = false) {
    const all = values(key);
    if (!all.length && optional) return '';
    if (all.length !== 1 || !all[0] && !optional) throw new VendorBatchError(bad);
    return all[0];
  }
  const vendorId = field('vendorId');
  const ids = values('productId');
  if (!identifier.safeParse(vendorId).success || !ids.length || ids.length > 100 ||
      new Set(ids).size !== ids.length || ids.some(id => !identifier.safeParse(id).success)) {
    throw new VendorBatchError('請選擇同一廠商的 1 至 100 項商品，每項限填一列');
  }
  function column(key: string) {
    const parts = values(key);
    if (parts.length !== ids.length) throw new VendorBatchError(bad);
    return parts;
  }
  function quantities(key: string) {
    return column(key).map(value => {
      if (!value && key !== 'quantity') return 0;
      if (!/^\d+$/.test(value) || !count.safeParse(Number(value)).success) throw new VendorBatchError('請填寫整數數量，未異動可留白');
      return Number(value);
    });
  }
  function reference(key: string) {
    const value = field(key).normalize('NFKC');
    if (!code.safeParse(value).success) throw new VendorBatchError('單號限 80 字，請填寫批號或單據識別碼');
    return value;
  }
  function link(key: string) {
    try { return googleSheetUrl(field(key, true)); }
    catch { throw new VendorBatchError('請核對寄貨明細的 Google 試算表連結'); }
  }
  return { vendorId, ids, field, column, quantities, reference, link };
}

function status(batch: VendorBatch) {
  if (batch.direct) return batch.items.every(i => i.shipped === batchMeasure(i).quantity) ? 'dispatched' : 'dispatch_pending';
  if (batch.items.every(i => i.received === batchMeasure(i).quantity)) return 'received';
  if (batch.items.some(i => i.received)) return 'partially_received';
  return batch.items.some(i => i.shipped) ? 'in_transit' : 'ordered';
}

// Only this supplier's tracking journal is written. No inventory, order, payout or Google Sheet mutation.
export async function saveVendorBatch(db: Pick<PrismaClient, '$transaction'>, actorId: string, data: FormData, kind: Entry['kind']) {
  const { vendorId, ids, field, column, quantities, reference, link } = readForm(data);
  return db.$transaction(async tx => {
    const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true } });
    if (!actor || !['admin', 'warehouse'].includes(actor.role)) throw new VendorBatchError('需要管理員或倉管權限');
    const vendor = await tx.vendor.findUnique({ where: { id: vendorId }, select: { status: true, notes: true } });
    if (!vendor) throw new VendorBatchError('找不到廠商');
    let value: Entry;
    let batch: VendorBatch;
    let previousStatus: string | null = null;
    if (kind === 'order') {
      if (vendor.status !== 'active') throw new VendorBatchError('已停用的廠商不能建立新批次');
      const direct = field('direct');
      if (!['0', '1'].includes(direct)) throw new VendorBatchError('請確認寄送方式');
      const units = column('unit'), amounts = quantities('quantity'), versions = column('version');
      const products = await tx.product.findMany({
        where: { vendorId, id: { in: ids }, status: 'active', productCategory: 'STANDARD' },
        select: { id: true, name: true, notes: true, sku: true, sourceSku: true, updatedAt: true },
      });
      const items = ids.map((productId, i) => {
        const product = products.find(p => p.id === productId);
        if (!product || product.updatedAt.toISOString() !== versions[i]) throw new VendorBatchError('商品或供應商已變更，請重新整理核對');
        const mode = supplyMode(product.sku, product.notes);
        if (direct === '1' ? mode !== 'direct' : mode !== 'stock' && mode !== 'order') {
          throw new VendorBatchError('請分開登記廠商直寄與送至匠寵商品，排除現做或未確認的商品');
        }
        const rule = readPurchaseRule(product.notes);
        if (!rule || rule.unit !== units[i]) throw new VendorBatchError('請先核對商品進貨規格與單位');
        const problem = vendorQuantityIssue(rule, amounts[i]);
        if (problem) throw new VendorBatchError(product.name + ' ' + problem);
        return { productId, name: product.name, sku: product.sku, sourceSku: product.sourceSku ?? null,
          unit: rule.unit, quantity: amounts[i], rule };
      });
      const sheets = readVendorSheets(vendor.notes);
      value = { kind, items, number: reference('number'), direct: direct === '1',
        orderUrl: sheets.order, dispatchUrl: link('dispatchUrl') ?? sheets.dispatch };
      batch = openBatch(vendorId, entryId(vendorId, value), '', value);
    } else {
      const batchId = field('batchId');
      const current = (await loadVendorBatches(tx, vendorId)).find(item => item.id === batchId);
      if (!current || current.revision !== field('revision')) throw new VendorBatchError(conflict);
      batch = current;
      previousStatus = status(batch);
      const shipped = quantities('shipped'), received = quantities('received');
      value = { kind, batchId, parent: batch.revision, document: reference('document'), url: link('url') ?? batch.dispatchUrl,
        lines: ids.map((productId, i) => ({ productId, shipped: shipped[i], received: received[i] })) };
      append(batch, value, '', entryId(vendorId, value));
    }
    // The primary key prevents a repeated document across batches. Serializable isolation
    // also rejects two independent documents built from the same previous revision.
    const row = await tx.statusAuditLog.create({
      data: { id: batch.revision, entityType, entityId: vendorId, actorId, actorType: actor.role,
        previousStatus, newStatus: status(batch), metadataJson: JSON.stringify(value) },
      select: { createdAt: true },
    });
    if (kind === 'order') batch.created = row.createdAt.toISOString();
    else batch.events[batch.events.length - 1].date = row.createdAt.toISOString();
    return batch;
  }, { isolationLevel: 'Serializable' });
}
