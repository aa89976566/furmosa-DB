import { prisma } from '@/lib/prisma';
import { readPurchaseRule } from '@/lib/inventory/purchase-rule';
import { supplyMode } from '@/lib/inventory/supply';
import { loadSupplyPriority } from '@/lib/inventory/supply-priority';
import { loadVendorBatches } from '@/lib/inventory/vendor-batch-store';
import { vendorBatchPrefill } from '@/lib/inventory/vendor-batch-prefill';
import { readVendorSheets } from '@/lib/inventory/vendor-sheets';
import { VendorDesk, VendorPicker } from './vendor-desk';

// Called only after SupplyPage checks the current database role. Send no raw notes, costs or orders.
export async function VendorDirectory({ vendorId, editable }: { vendorId?: string; editable: boolean }) {
  try {
    if (!vendorId) {
      const [vendors, activity] = await Promise.all([
        prisma.vendor.findMany({
          select: { id: true, vendorId: true, status: true, name: true, notes: true,
            _count: { select: { products: { where: { status: 'active', productCategory: 'STANDARD' } } } } },
          orderBy: { name: 'asc' },
        }),
        prisma.statusAuditLog.groupBy({ by: ['entityId'], where: { entityType: 'hq_vendor_batch' }, _max: { createdAt: true } }),
      ]);
      const recent = new Map(activity.map(a => [a.entityId, a._max.createdAt?.getTime() ?? 0]));
      return <VendorPicker editable={editable} rows={vendors
        .filter(v => v.status === 'active' || recent.has(v.id))
        .sort((a,b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0) || b._count.products - a._count.products)
        .map(v => {
          const links = readVendorSheets(v.notes);
          return { id: v.id, code: v.vendorId, name: v.name, count: v._count.products, inactive: v.status !== 'active',
            order: Boolean(links.order), dispatch: Boolean(links.dispatch), history: recent.has(v.id) };
        })} />;
    }
    const vendor = await prisma.vendor.findUnique({
      where: { id: vendorId }, select: { id: true, name: true, vendorId: true, notes: true, status: true,
        products: { where: { status: 'active', productCategory: 'STANDARD' }, orderBy: { name: 'asc' },
          select: { id: true, vendorId: true, name: true, unit: true, sku: true, notes: true, updatedAt: true } } },
    });
    if (!vendor) return <p role="alert">找不到這家廠商。<a className="underline" href="/inventory/supply?tab=vendors">重新選擇廠商</a></p>;
    const [batches, priority] = await Promise.all([
      loadVendorBatches(prisma, vendor.id),
      loadSupplyPriority(prisma).catch(() => null),
    ]);
    const active = vendor.status === 'active';
    const prefill = Object.fromEntries(batches.filter(b => !b.direct && editable && active).map(batch => {
      const check = vendorBatchPrefill(batch, vendor.products);
      return [batch.id, 'error' in check ? check.error : ''];
    }));
    return <VendorDesk key={vendor.id} vendor={{ id: vendor.id, code: vendor.vendorId, name: vendor.name,
      active, sheets: readVendorSheets(vendor.notes) }} editable={editable} initial={batches} prefill={prefill}
      products={vendor.products.map(p => ({
        id: p.id, name: p.name, sku: p.sku, version: p.updatedAt.toISOString(),
        mode: supplyMode(p.sku, p.notes), rule: readPurchaseRule(p.notes), pending: priority?.get(p.id) ?? 0,
      })).sort((a,b) => b.pending - a.pending)} />;
  } catch {
    return <p role="alert" className="rounded-xl border bg-card p-5">無法完整讀取廠商及叫貨紀錄。請重新整理後再核對，勿重複叫貨。</p>;
  }
}
