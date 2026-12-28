import type { PrismaClient } from '@prisma/client';
import { batchProgressLines, batchProgressSelect } from './vendor-batch-receipt';
import { replayVendorBatches } from './vendor-batch-store';
import type { VendorBatch } from './vendor-batches';

type Db = Pick<PrismaClient, 'user' | 'statusAuditLog' | 'purchaseOrder' | 'vendor'>;
type Row = { number: string; vendor: string; action: string; href: string; priority: number };
const pageSize = 1000;
type JournalRow = { entityId: string; id: string; metadataJson: string | null; createdAt: Date };

// A work perspective is not an access grant. Read no stock data until the current role is verified.
export async function loadReceivingWork(db: Db, userId?: string) {
  if (!userId) return null;
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user || !['admin', 'warehouse'].includes(user.role)) return null;

  // One read for small teams. Older batches can still be open, so finish the journal
  // before replaying parent chains, including when a supplier spans multiple pages.
  const grouped = new Map<string, JournalRow[]>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const journal: JournalRow[] = await db.statusAuditLog.findMany({
      where: { entityType: 'hq_vendor_batch' }, take: pageSize + 1,
      orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { entityId: true, id: true, metadataJson: true, createdAt: true },
    });
    for (const row of journal.slice(0, pageSize)) {
      if (seen.has(row.id)) return { rows: [] as Row[], incomplete: true };
      seen.add(row.id);
      if (!grouped.has(row.entityId)) grouped.set(row.entityId, []);
      grouped.get(row.entityId)!.push(row);
    }
    if (journal.length <= pageSize) break;
    cursor = journal[pageSize - 1].id;
  }
  let incomplete = false;
  const batches: VendorBatch[] = [];
  for (const [id, events] of grouped) {
    try {
      batches.push(...replayVendorBatches(id, events).filter(b => !b.direct && b.items.some(i => i.shipped > 0)));
    } catch { incomplete = true; }
  }
  const rows: Row[] = [];
  if (!batches.length) return { rows, incomplete };
  const vendorIds = [...new Set(batches.map(b => b.vendorId))];
  const [vendors, orders] = await Promise.all([
    db.vendor.findMany({ where: { id: { in: vendorIds } }, select: { id: true, name: true, status: true } }),
    db.purchaseOrder.findMany({
      where: { vendorId: { in: vendorIds }, supplierDocumentNumber: { in: batches.map(b => b.number) } },
      select: batchProgressSelect,
    }),
  ]);
  const byId = new Map(vendors.map(v => [v.id, v]));
  const byDocument = new Map(orders.map(o => [JSON.stringify([o.vendorId, o.supplierDocumentNumber]), o]));
  for (const batch of batches) {
    const { vendorId, number } = batch;
    const order = byDocument.get(JSON.stringify([vendorId, number]));
    const vendor = byId.get(vendorId);
    if (!vendor) { incomplete = true; continue; }
    const href = '/inventory/supply?tab=vendors&vendor=' + encodeURIComponent(vendorId) + '#batch-' + encodeURIComponent(batch.id);
    const counted = batch.items.some(i => i.received > 0);
    // Cancelling a purchase order does not reverse a physical count in the supplier journal.
    if (order?.status === 'cancelled') {
      if (counted) rows.push({ number, vendor: vendor.name, href, priority: 1, action: '已作廢但有實收，請核對' });
      continue;
    }
    const waiting = batch.items.some(i => i.shipped > i.received);
    let action = '';
    let priority = 2;
    if (order) {
      try {
        const lines = batchProgressLines(batch, order);
        if (order.status === 'received') continue;
        if (order.status !== 'pending_receipt') action = '核對單據差異';
        else if (lines.some(line => line.quantityGrams > 0)) action = '待入庫';
      } catch { action = '核對單據差異'; }
    } else if (counted) {
      action = '已點收，核對原批次';
    }
    if (!action && !waiting) continue;
    if (vendor.status !== 'active') action = '廠商已停用，請核對';
    if (action) priority = action === '待入庫' ? 0 : 1;
    if (waiting) action = action ? action + ' · 另有待點收' : '待點收，貨到後登記';
    rows.push({ number, vendor: vendor.name, action, priority, href });
  }
  rows.sort((a, b) => a.priority - b.priority);
  return { rows, incomplete };
}
