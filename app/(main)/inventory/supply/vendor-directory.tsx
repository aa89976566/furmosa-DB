import { prisma } from '@/lib/prisma';
import { purchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import { supplySettings } from '@/lib/inventory/supply-settings';
import { vendorGuide } from '@/lib/inventory/vendor-order-guide';
import { loadSupplyPriority } from '@/lib/inventory/supply-priority';
import { loadVendorBatches } from '@/lib/inventory/vendor-batch-store';
import { batchStockSelection, vendorBatchPrefill } from '@/lib/inventory/vendor-batch-prefill';
import { batchReceiptPlan } from '@/lib/inventory/vendor-batch-receipt';
import { VendorDesk, VendorPicker, type BatchProgress } from './vendor-desk';

// Called only after SupplyPage checks the current database role. Send no raw notes, costs or orders.
export async function VendorDirectory({ vendorId, editable, q }: { vendorId?: string; editable: boolean; q: string }) {
  try {
    if (!vendorId) {
      const [vendors, activity] = await Promise.all([
        prisma.vendor.findMany({
          select: { id: true, vendorId: true, status: true, name: true, notes: true,
            products: { where: { status: 'active', productCategory: 'STANDARD' }, select: { sku: true, notes: true } } },
          orderBy: { name: 'asc' },
        }),
        prisma.statusAuditLog.groupBy({ by: ['entityId'], where: { entityType: 'hq_vendor_batch' }, _max: { createdAt: true } }),
      ]);
      const recent = new Map(activity.map(a => [a.entityId, a._max.createdAt?.getTime() ?? 0]));
      return <VendorPicker key={q} initialQuery={q} editable={editable} rows={vendors
        .filter(v => v.status === 'active' || recent.has(v.id))
        .sort((a,b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0) || b.products.length - a.products.length)
        .map(v => {
          const guide = vendorGuide(v);
          return { id: v.id, code: v.vendorId, name: v.name, inactive: v.status !== 'active',
            ...guide.summary(v.products), history: recent.has(v.id) };
        })} />;
    }
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId }, select: { id: true, name: true, vendorId: true, notes: true, status: true,
        products: { where: { status: 'active', productCategory: 'STANDARD' }, orderBy: { name: 'asc' },
          select: { ...batchStockSelection, id: true, vendorId: true, name: true, unit: true, sku: true, sourceSku: true, notes: true, updatedAt: true } } },
    });
    if (!vendor) return <p role="alert">找不到這家廠商。<a className="underline" href="/inventory/supply?tab=vendors">重新選擇廠商</a></p>;
    const [batches, priority] = await Promise.all([
      loadVendorBatches(prisma, vendor.id),
      loadSupplyPriority(prisma).catch(() => null),
    ]);
    const guide = vendorGuide(vendor);
    const active = vendor.status === 'active';
    const prefill = Object.fromEntries(batches.filter(b => !b.direct && editable && active).map(batch => {
      const check = vendorBatchPrefill(batch, vendor.products);
      return [batch.id, 'error' in check ? check.error : ''];
    }));
    // Select quantities only for the open vendor. Costs and receipt details stay server-side.
    const progress: Record<string, BatchProgress> = {};
    const inbound = editable ? batches.filter(b => !b.direct) : [];
    if (inbound.length) {
      const receipt = { select: { id: true, purchaseOrderId: true, items: {
        select: { sourceOrderItemId: true, productId: true, quantityGrams: true },
      } } } as const;
      const orders = await prisma.purchaseOrder.findMany({
        where: { vendorId, supplierDocumentNumber: { in: inbound.map(b => b.number) } },
        select: { id: true, status: true, vendorId: true, warehouseId: true, supplierDocumentNumber: true,
          items: { select: { id: true, productId: true, unit: true, quantityGrams: true } }, receipt, receipts: receipt },
      });
      const byNumber = new Map(orders.map(order => [order.supplierDocumentNumber, order]));
      for (const batch of inbound) {
        const order = byNumber.get(batch.number);
        if (!order) continue;
        try {
          const { lines } = batchReceiptPlan(batch, order);
          progress[batch.id] = { status: order.status, posted: Object.fromEntries(lines.map(line => [line.productId, line.posted])) };
        } catch {
          progress[batch.id] = { status: 'conflict', posted: {} };
        }
      }
    }
    return <VendorDesk progress={progress} key={vendor.id} vendor={{ id: vendor.id, code: vendor.vendorId, name: vendor.name,
      active, sheets: guide.sheets }} editable={editable} initial={batches} prefill={prefill}
      products={vendor.products.map(p => ({
        ...supplySettings({ ...p, vendor }), name: p.name, sku: p.sku, channel: guide.setup(p).channel,
        reference: active && editable ? purchaseUnitReference({ sku: p.sku, sourceSku: p.sourceSku, name: p.name, unit: p.unit, vendorName: vendor.name }) : null,
        pending: priority?.get(p.id) ?? 0,
      })).sort((a,b) => b.pending - a.pending)} />;
  } catch {
    return <p role="alert" className="rounded-xl border bg-card p-5">無法完整讀取廠商及叫貨紀錄。請重新整理後再核對，勿重複叫貨。</p>;
  }
}
