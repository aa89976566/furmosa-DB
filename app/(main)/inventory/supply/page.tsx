import Link from 'next/link';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { OperationTabs } from '@/components/layout/operation-tabs';
import { PageHeader } from '@/components/shared/page-header';
import { PurchaseWork } from '@/components/orders/purchase-work';
import { canViewSupply, inventoryUnit } from '@/lib/inventory/workbench';
import { VendorDirectory } from './vendor-directory';
import { readVendorSheets } from '@/lib/inventory/vendor-sheets';
import { purchaseUnitReference } from '@/lib/inventory/purchase-unit-reference';
import { supplySettings } from '@/lib/inventory/supply-settings';
import { supplyMode, stockGapGrams } from '@/lib/inventory/supply';
import { incomingHqGrams } from '@/lib/inventory/dashboard-procurement';
import { loadSupplyPriority } from '@/lib/inventory/supply-priority';
import { loadOutstandingDemand } from '@/lib/inventory/load-outstanding-demand';
import { SourceList, type SourceRow } from './source-list';

export const dynamic = 'force-dynamic';

async function productRows(product: string | undefined, editable: boolean): Promise<SourceRow[]> {
  const [priority, products] = await Promise.all([
    loadSupplyPriority(prisma).catch(() => null),
    prisma.product.findMany({
      where: { id: product, productCategory: 'STANDARD', status: { in: ['active', 'draft'] } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true, name: true, sku: true, productId: true, sourceSku: true, notes: true, updatedAt: true,
        unit: true, category: true, status: true, inventorySourceProductId: true,
        vendor: { select: { id: true, name: true, notes: true, status: true, supplierConsignmentEnabled: true } },
        priceTiers: { where: { status: 'active' }, select: {
          variantName: true, sku: true, shopifySku: true, weightGrams: true, unit: true, unitQty: true,
          inventoryPolicy: true, inventorySourceTierId: true, bundleComponents: { select: { componentProductId: true }, take: 1 },
        } },
        inventoryBalances: { where: { warehouse: { code: 'WH-MAIN' } },
          select: { quantity: true, unit: true, lastCountedAt: true } },
      },
    }),
  ]);
  const comparable = products.filter(p => p.status === 'active' && supplyMode(p.sku, p.notes) === 'stock'
    && ['staple_food', 'treats', 'freeze_dried', 'health'].includes(p.category)
    && inventoryUnit(p.unit) === 'g' && inventoryUnit(p.inventoryBalances[0]?.unit) === 'g'
    && p.inventoryBalances[0]?.lastCountedAt && !p.inventorySourceProductId
    && !p.priceTiers.some(t => t.inventoryPolicy === 'variant' || t.inventorySourceTierId || t.bundleComponents.length));
  const counts = new Map<string, SourceRow['counts']>();
  if (comparable.length) {
    // Only calculate a demand gap when both snapshots are available. Partial receipts are already on hand.
    const receipt = { select: { id: true, purchaseOrderId: true,
      items: { select: { productId: true, quantityGrams: true, sourceOrderItemId: true } } } } as const;
    try {
      const [demand, purchases] = await Promise.all([
        loadOutstandingDemand(prisma),
        prisma.purchaseOrder.findMany({
          where: { status: 'pending_receipt', warehouse: { code: 'WH-MAIN' } },
          select: { id: true, warehouse: { select: { code: true } },
            items: { select: { id: true, productId: true, productName: true, quantityGrams: true, unit: true } },
            receipt, receipts: receipt },
        }),
      ]);
      const pending = incomingHqGrams(purchases);
      for (const p of comparable) {
        const reserved = demand.reserved.get(p.id) ?? 0;
        const incoming = pending.get(p.id) ?? 0;
        const gap = stockGapGrams(p.inventoryBalances[0].quantity, reserved, incoming, demand.complete);
        if (gap !== null) counts.set(p.id, { reserved, incoming, gap });
      }
    } catch {
      // The source directory must remain usable when the demand snapshot times out.
    }
  }
  return products.map(p => {
    const vendor = p.vendor?.status === 'active' ? p.vendor : null;
    const balance = p.inventoryBalances[0];
    const variant = p.priceTiers.some(t => t.inventoryPolicy === 'variant' || t.inventorySourceTierId);
    return {
      ...supplySettings(p), name: p.name, sku: p.sku, codes: [...new Set([p.sku, p.sourceSku, p.productId].filter(Boolean))].join(' · '),
      draft: p.status === 'draft',
      reference: vendor && editable ? purchaseUnitReference({ sku: p.sku, sourceSku: p.sourceSku, name: p.name, unit: p.unit, vendorName: vendor.name }) : null,
      vendorId: vendor?.id, sheets: vendor ? readVendorSheets(vendor.notes) : undefined,
      vendor: vendor?.name ?? (p.vendor ? '供應商已停用' : ''), consigned: Boolean(vendor?.supplierConsignmentEnabled),
      specs: p.priceTiers.map(t => [...new Set([t.variantName, t.sku, t.shopifySku,
        t.weightGrams ? t.weightGrams + 'g' : t.unitQty + t.unit].filter(Boolean))].join(' · ')),
      pendingOrders: priority ? priority.get(p.id) ?? 0 : null,
      balance: variant ? '依規格查庫存' : p.inventorySourceProductId ? '共用庫存，請核對'
        : balance ? '主倉帳面 ' + balance.quantity + ' ' + balance.unit + (balance.lastCountedAt ? '' : '（待盤點）') : null,
      counts: counts.get(p.id) ?? null, grams: p.unit === 'g',
    };
  }).sort((a, b) => (b.pendingOrders ?? 0) - (a.pendingOrders ?? 0) || Number(a.draft) - Number(b.draft));
}

async function SourceDirectory({ product, editable, focus, q }: { product?: string; editable: boolean; focus: string; q: string }) {
  try {
    const rows = await productRows(product, editable);
    return <SourceList key={product ?? focus + ':' + q} initialQuery={q} focus={focus} rows={rows} editable={editable} single={Boolean(product)} />;
  } catch {
    return <p role="alert" className="rounded-xl border bg-card p-5">目前無法讀取貨源，請重新整理。已有訂單可切到「訂單備貨」核對。</p>;
  }
}

export default async function SupplyPage({ searchParams }: { searchParams: Promise<{ tab?: string; vendor?: string; product?: string; focus?: string; q?: string }> }) {
  const [session, query] = await Promise.all([getCurrentUser(), searchParams]);
  const actor = session?.userId && await prisma.user.findUnique({ where: { id: session.userId }, select: { role: true } });
  if (!actor || !canViewSupply(actor.role)) return <PageHeader title="備貨與貨源" description="請使用有備貨權限的 HQ 帳號登入。" />;
  const editable = actor.role === 'admin' || actor.role === 'warehouse';
  const orders = query.tab === 'orders';
  const vendors = query.tab === 'vendors';
  const vendor = typeof query.vendor === 'string' && query.vendor || undefined;
  const tabs = [
    { name: '查貨源', href: '/inventory/supply', active: !orders && !vendors },
    { name: '訂單備貨', href: '/inventory/supply?tab=orders', active: orders },
    { name: '合併叫貨', href: '/inventory/supply?tab=vendors', active: vendors },
  ];
  const product = typeof query.product === 'string' && query.product || undefined;
  const q = !product && typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';
  const focus = !product && (query.focus === 'pending' || query.focus === 'line') ? query.focus : 'all';
  return <div className="mx-auto w-full max-w-[1500px]">
    <OperationTabs section="inventory" active="備貨與貨源" />
    <PageHeader title="備貨與貨源" description="查商品要去哪裡訂，或按訂單登記備貨進度。"
      actions={editable && <Link className="rounded-lg border px-4 py-2 text-sm font-medium hover:bg-muted" href="/inventory/purchases?view=pending">查待收貨</Link>} />
    <div className="space-y-4 p-4 sm:p-6">
      <nav aria-label="備貨操作" className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border bg-card p-1">
        {tabs.map(({ name, href, active }) => <Link key={name} prefetch={false}
          href={href} aria-current={active ? 'page' : undefined}
          className="rounded-lg px-2 py-2.5 text-sm font-bold hover:bg-muted aria-[current=page]:bg-[#ffcf19] aria-[current=page]:text-black sm:px-5 sm:text-base">{name}</Link>)}
      </nav>
      {orders && product && <p className="text-sm">目前只顯示所選商品。<Link href="/inventory/supply?tab=orders" className="ml-2 underline">查看全部備貨訂單</Link></p>}
      {vendors ? <VendorDirectory q={q} vendorId={vendor} editable={editable} /> : orders ? <PurchaseWork today standalone productId={product} /> : <SourceDirectory product={product} editable={editable} focus={focus} q={q} />}
    </div>
  </div>;
}
