import { OperationTabs } from '@/components/layout/operation-tabs';
import { refillPriceLabel } from '@/lib/refill/constants';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import {
  ProductManagementList,
  type ProductManagementRow,
} from '@/components/products/product-management-list';
import { Button } from '@/components/ui/button';
import { productCategoryLabel } from '@/lib/labels';
import { formatCurrency } from '@/lib/format';
import { formatPriceRange } from '@/lib/product-variations';
import { ListChecks, Plus, ScanSearch } from 'lucide-react';
import type { Prisma } from '@prisma/client';
import { productSearchWhere } from '@/lib/site-search';
import { deriveProductReadiness } from '@/lib/products/readiness';

export const dynamic = 'force-dynamic';

const VALID_STATUSES = ['active', 'inactive', 'draft'] as const;
const PAGE_SIZE = 200;

function productPageHref(q: string, status: string, page: number) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (status) params.set('status', status);
  if (page > 1) params.set('page', String(page));
  return `/products${params.size ? `?${params}` : ''}`;
}

export default async function ProductsPage(
  props: {
    searchParams?: Promise<{ q?: string; status?: string; page?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const q = typeof searchParams?.q === 'string' ? searchParams.q.normalize('NFKC').trim().slice(0, 120) : '';
  const rawPage = typeof searchParams?.page === 'string' ? searchParams.page : '';
  const page = /^\d{1,5}$/.test(rawPage) ? Math.max(1, Number(rawPage)) : 1;
  const status =
    searchParams?.status && (VALID_STATUSES as readonly string[]).includes(searchParams.status)
      ? searchParams.status
      : '';

  const where: Prisma.ProductWhereInput = {
    ...(productSearchWhere(q, { managementCategoryLabels: productCategoryLabel }) ?? {}),
    ...(status ? { status } : {}),
  };

  const [products, totalAll, activeCount, filteredCount] = await Promise.all([
    prisma.product.findMany({
      where,
      select: {
        id: true,
        productId: true,
        name: true,
        sku: true,
        category: true,
        productCategory: true,
        status: true,
        imageUrl: true,
        price: true,
        reorderPoint: true,
        consignmentEnabled: true,
        wholesaleEnabled: true,
        defaultConsignmentCommissionMode: true,
        defaultConsignmentCommissionValue: true,
        vendor: { select: { id: true, name: true } },
        priceTiers: {
          select: {
            price: true,
            inventoryPolicy: true, inventoryUnit: true, variantName: true,
            variantBalances: { select: { quantity: true } },
            inventorySourceTier: { select: { variantBalances: { select: { quantity: true } } } },
            status: true,
            sku: true,
            shopifySku: true,
            defaultWholesaleUnitPrice: true,
          },
        },
        inventoryBalances: { select: { quantity: true } },
      },
      orderBy: { productId: 'asc' },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    prisma.product.count(),
    prisma.product.count({ where: { status: 'active' } }),
    q || status ? prisma.product.count({ where }) : Promise.resolve(null),
  ]);
  const totalMatches = filteredCount ?? totalAll;
  const pageCount = Math.max(1, Math.ceil(totalMatches / PAGE_SIZE));
  if (page > pageCount) redirect(productPageHref(q, status, pageCount));

  const rows: ProductManagementRow[] = products.map((product) => {
    const variantTiers = product.priceTiers.filter(t => t.inventoryPolicy === 'variant');
    const onHand = variantTiers.length
      ? variantTiers.reduce((sum,t) => sum+(t.inventorySourceTier?.variantBalances ?? t.variantBalances).reduce((n,b)=>n+b.quantity,0),0)
      : product.inventoryBalances.reduce((sum, balance) => sum + balance.quantity, 0);
    const inventorySummary = variantTiers.length
      ? variantTiers.map(t => `${t.variantName ?? t.sku ?? '規格'}${t.inventorySourceTier ? '（共用）' : ''} ${(t.inventorySourceTier?.variantBalances ?? t.variantBalances).length ? (t.inventorySourceTier?.variantBalances ?? t.variantBalances).reduce((sum,b)=>sum+b.quantity,0)+' '+(t.inventoryUnit ?? '') : '尚未開帳'}`).join(' ／ ')
      : undefined;
    const activeTiers = product.priceTiers.filter((tier) => tier.status !== 'archived');
    return {
      id: product.id,
      productId: product.productId,
      name: product.name,
      sku: product.sku,
      imageUrl: product.imageUrl,
      categoryLabel: productCategoryLabel[product.category] ?? product.category,
      vendorName: product.vendor?.name ?? null,
      status: product.status,
      statusLabel: product.status === 'active' ? '上架' : product.status === 'draft' ? '草稿' : '下架',
      priceRange: product.productCategory === 'JAR_EXCHANGE' ? refillPriceLabel() : activeTiers.length > 0
        ? formatPriceRange(activeTiers.map((tier) => tier.price))
        : formatCurrency(Number(product.price)),
      onHand, inventorySummary,
      lowStock: variantTiers.length ? variantTiers.some(t => !(t.inventorySourceTier?.variantBalances ?? t.variantBalances).length || (t.inventorySourceTier?.variantBalances ?? t.variantBalances).reduce((sum,b)=>sum+b.quantity,0) <= product.reorderPoint) : onHand <= product.reorderPoint,
      readiness: deriveProductReadiness({
        consignmentEnabled: product.consignmentEnabled,
        wholesaleEnabled: product.wholesaleEnabled,
        defaultConsignmentCommissionMode: product.defaultConsignmentCommissionMode,
        defaultConsignmentCommissionValue: product.defaultConsignmentCommissionValue,
        priceTiers: product.priceTiers,
      }),
    };
  });

  return (
    <>
      <PageHeader
        title="商品管理"
        description={
          q || status
            ? `篩選結果 ${totalMatches} 筆 · 資料庫共 ${totalAll} 個商品`
            : `共 ${totalAll} 個商品（上架 ${activeCount}）· 管理規格、SKU 與店家合作條件`
        }
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link href="/products/shopify-candidates">
                <ListChecks className="mr-1 h-4 w-4" />
                Shopify 待建商品
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href="/products/shopify-audit">
                <ScanSearch className="mr-1 h-4 w-4" />
                檢查 Shopify 商品
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/products/new">
                <Plus className="mr-1 h-4 w-4" />
                新增商品
              </Link>
            </Button>
          </>
        }
      />
      <OperationTabs section="products" active="全部商品" />
      <div className="min-w-0 p-4 sm:p-6">
        <ProductManagementList key={`${q}:${status}:${page}`} rows={rows} initialQuery={q} initialStatus={status} />
        {pageCount > 1 ? (
          <nav aria-label="商品分頁" className="mt-4 flex flex-wrap items-center justify-center gap-3">
            {page > 1 ? <Button variant="outline" size="sm" asChild><Link href={productPageHref(q, status, page - 1)}>上一頁</Link></Button> : null}
            <span className="text-sm text-muted-foreground">第 {page} / {pageCount} 頁 · 共 {totalMatches} 筆</span>
            {page < pageCount ? <Button variant="outline" size="sm" asChild><Link href={productPageHref(q, status, page + 1)}>下一頁</Link></Button> : null}
          </nav>
        ) : null}
      </div>
    </>
  );
}
