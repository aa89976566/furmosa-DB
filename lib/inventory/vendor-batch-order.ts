import type { PrismaClient } from '@prisma/client';
import { VendorBatchError } from './vendor-batches';
import { loadVendorBatches } from './vendor-batch-store';
import { batchStockSelection, vendorBatchPrefill } from './vendor-batch-prefill';

type PurchaseDb = Pick<PrismaClient, 'user' | 'vendor' | 'product' | 'purchaseReceipt' | 'purchaseOrder' | 'statusAuditLog'>;
type PreparedOrder = {
  vendorId: string; vendorName: string; id: string; number: string;
  items: Array<{ productId: string; name: string; sku: string; quantity: number; unit: string; ordered: string }>;
};

// Both the entry page and submission must recheck the session, source batch, and current products.
export async function loadVendorBatchOrder(
  db: PurchaseDb, user: { userId: string; role: string }, vendorId: string, batchId: string,
): Promise<PreparedOrder | { existing: string } | { error: string }> {
  const denied = { error: '只有管理員或倉管可從叫貨批次建立採購單。若剛調整權限，請先登出再登入。' };
  const roles = ['admin', 'warehouse'];
  if (!user.userId || !roles.includes(user.role)) return denied;
  if (![vendorId, batchId].every(value => typeof value === 'string' && /^[\w-]{1,128}$/.test(value))) {
    return { error: '請從合併叫貨選擇廠商及批次。' };
  }
  try {
    const actor = await db.user.findFirst({ where: { id: user.userId, role: { in: roles } }, select: { id: true } });
    if (!actor) return denied;
    const batch = (await loadVendorBatches(db, vendorId)).find(value => value.id === batchId);
    if (!batch) return { error: '查無此廠商的叫貨批次。' };
    if (batch.direct) return { error: '廠商直寄不建立主倉採購單。' };
    const where = { vendorId_supplierDocumentNumber: { vendorId, supplierDocumentNumber: batch.number } };
    const [order, receipt] = await Promise.all([
      db.purchaseOrder.findUnique({ where, select: { id: true } }),
      db.purchaseReceipt.findUnique({ where, select: { id: true } }),
    ]);
    if (order) return { existing: '/inventory/purchase-orders/' + order.id };
    if (receipt) return { existing: '/inventory/purchases/' + receipt.id };

    const [vendor, products] = await Promise.all([
      db.vendor.findFirst({ where: { id: vendorId, status: 'active' }, select: { name: true } }),
      db.product.findMany({
        where: { id: { in: batch.items.map(item => item.productId) }, vendorId, status: 'active', productCategory: 'STANDARD' },
        select: { ...batchStockSelection, id: true, name: true, sku: true, unit: true, vendorId: true, notes: true },
      }),
    ]);
    if (!vendor) return { error: '此供應商已停用或不存在。' };
    const result = vendorBatchPrefill(batch, products);
    if ('error' in result) return result;
    const byId = new Map(products.map(product => [product.id, product]));
    return {
      vendorId, vendorName: vendor.name, id: batch.id, number: batch.number,
      items: result.items.map((item, index) => {
        const { name, sku, unit } = byId.get(item.productId)!;
        const line = batch.items[index];
        return { ...item, name, sku, unit, ordered: line.quantity + ' ' + line.unit };
      }),
    };
  } catch (error) {
    return { error: error instanceof VendorBatchError ? error.message : '無法核對原批次與既有單據，請稍後再試。' };
  }
}
