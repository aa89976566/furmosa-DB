import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { redirect } from 'next/navigation';
import { readVendorSheets } from '@/lib/inventory/vendor-sheets';
import { supplyLinks, supplyMode } from '@/lib/inventory/supply';
import { OperationTabs } from '@/components/layout/operation-tabs';
import { HealthList } from './workspace';

export default async function HealthPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const actor = await getCurrentUser();
  if (!actor || actor.role === 'inventory_reviewer') redirect('/products');
  const margin = (await searchParams).mode === 'margin';
  const [products, vendors] = await Promise.all([
    prisma.product.findMany({
      where: { status: { in: ['active', 'draft'] } },
      orderBy: { productId: 'asc' },
      select: {
        id: true,
        productId: true,
        sku: true,
        name: true,
        updatedAt: true,
        price: true,
        cost: true,
        imageUrl: true,
        notes: true,
        productCategory: true,
        vendor: { select: { name: true, notes: true, status: true } },
        priceTiers: { select: { variantName: true, sku: true, status: true, cost: true, price: true } },
      },
    }),
    prisma.vendor.findMany({
      where: { status: 'active' },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  const rows = products.map((p) => ({
    id: p.id,
    code: p.productId,
    name: p.name,
    image: p.imageUrl,
    version: p.updatedAt.toISOString(),
    vendor: p.vendor?.status === 'active' ? p.vendor.name : undefined,
    mode: p.productCategory === 'STANDARD' ? supplyMode(p.sku, p.notes) : null,
    hasOrderSheet: p.vendor?.status === 'active' && Boolean(readVendorSheets(p.vendor.notes).order),
    links: supplyLinks(p.notes, p.vendor?.status === 'active' ? p.vendor.notes : null, p.vendor?.status === 'active' ? p.vendor.name : null),
    simple: p.productCategory === 'STANDARD' && !p.priceTiers.length,
    tiers: p.priceTiers.length
      ? p.priceTiers
          .filter((t) => t.status !== 'archived')
          .map((t) => ({ name: t.variantName || t.sku || '規格', cost: t.cost, price: t.price }))
      : [{ name: '基本', price: p.price, cost: p.cost }],
  }));
  return (
    <div className="space-y-4 py-5">
      <h1 className="px-5 text-3xl font-bold">商品管理</h1>
      <OperationTabs section="products" active={margin ? '價格與利潤' : '商品健檢'} />
      <HealthList
        key={String(margin)}
        rows={rows}
        vendors={vendors}
        margin={margin}
        editable={['admin', 'warehouse'].includes(actor.role)}
      />
    </div>
  );
}
