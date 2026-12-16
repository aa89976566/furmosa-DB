import { MobilePages } from '../mobile-pages';
import { TypeFilter } from './type-filter';
import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDateTime, formatNumber } from '@/lib/format';
import { inventoryTxnTypeLabel } from '@/lib/labels';

const INVENTORY_TXN_TYPES = [
  'purchase_in',
  'sales_out',
  'transfer',
  'adjustment',
  'stocktake',
  'return_in',
  'return_out',
] as const;

export const dynamic = 'force-dynamic';

export default async function InventoryTxnsPage(
  props: {
    searchParams: Promise<{ type?: string; product?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const where: Prisma.InventoryTransactionWhereInput = {};
  if (searchParams.product) where.productId = searchParams.product;
  if (
    searchParams.type &&
    (INVENTORY_TXN_TYPES as readonly string[]).includes(searchParams.type)
  ) {
    where.type = searchParams.type;
  }

  const txns = await prisma.inventoryTransaction.findMany({
    where,
    include: { product: true, warehouse: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });

  const types: { key: string; label: string }[] = [
    { key: '', label: '全部' },
    ...INVENTORY_TXN_TYPES.map((t) => ({
      key: t,
      label: inventoryTxnTypeLabel[t],
    })),
  ];

  return (
    <>
      <section className="mx-auto max-w-lg space-y-2 px-3 py-2 [overflow-wrap:anywhere] md:hidden">
        <header className="flex items-center justify-between gap-2">
          <Link className="flex min-h-11 items-center text-sm text-primary" href={searchParams.product && txns[0] ? '/inventory?q=' + encodeURIComponent(txns[0].product.sku) : '/inventory'}>‹ 庫存</Link>
          <h1 className="text-base font-semibold">異動紀錄</h1>
          <TypeFilter options={types} current={searchParams.type ?? ''} product={searchParams.product} />
        </header>
        {searchParams.product && <div className="flex items-center justify-between gap-2 text-sm">
          <strong>{txns[0]?.product.name ?? '指定商品'}</strong>
          <Link className="flex min-h-11 shrink-0 items-center text-primary underline" href="/inventory/transactions">全部商品</Link>
        </div>}
        <div className="divide-y rounded-xl border bg-card text-sm">
          {!txns.length && <p className="p-4">沒有符合的異動紀錄</p>}
          <MobilePages size={4} key={JSON.stringify([searchParams.product, searchParams.type])}>
            {txns.map(t => <details key={t.id} className="px-3">
              <summary className="block cursor-pointer py-3 [&::-webkit-details-marker]:hidden">
                {!searchParams.product && <span className="mb-1 block truncate font-semibold">{t.product.name}</span>}
                <span className="flex items-center justify-between gap-2">
                  <StatusBadge kind="inventory" value={t.type} />
                  <strong className="text-right text-lg tabular-nums">{formatNumber(t.quantity)} {t.unit ?? '（舊紀錄）'}</strong>
                </span>
                <span className="mt-1 flex justify-between gap-2 pr-3 text-xs text-muted-foreground">
                  <time>{formatDateTime(t.createdAt)}</time><span>明細 ▾</span>
                </span>
              </summary>
              <div className="space-y-1 border-t py-2">
                <Link className="block py-2 text-primary underline" href={'/products/' + t.product.id}>{t.product.name} · {t.product.sku}</Link>
                <p>倉庫　{t.warehouse.name}</p><p>單號　{t.txnNumber}</p>
                <p>關聯　{t.eventKey?.startsWith('quantity-count:') ? '數量盤點' : t.reference ?? '—'}</p>
                <p className="whitespace-pre-wrap">備註　{t.note ?? '—'}</p>
              </div>
            </details>)}
          </MobilePages>
        </div>
      </section>
      <div className="hidden md:block">
      <PageHeader
        title="庫存異動紀錄"
        description="採購入庫、銷售出庫、調撥、盤點、退貨等所有異動"
      />
      <div className="space-y-4 p-6">
        <div className="flex flex-wrap gap-2">
          {types.map((t) => {
            const active = (searchParams.type ?? '') === t.key;
            const params = new URLSearchParams();
            if (t.key) params.set('type', t.key);
            if (searchParams.product) params.set('product', searchParams.product);
            const href = `/inventory/transactions${params.size ? `?${params}` : ''}`;
            return (
              <Button
                key={t.key}
                size="sm"
                variant={active ? 'default' : 'outline'}
                asChild
              >
                <Link href={href}>{t.label}</Link>
              </Button>
            );
          })}
        </div>

        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>異動單號</TableHead>
                <TableHead>類型</TableHead>
                <TableHead>商品</TableHead>
                <TableHead>倉庫</TableHead>
                <TableHead className="text-right">數量</TableHead>
                <TableHead>關聯</TableHead>
                <TableHead>備註</TableHead>
                <TableHead>時間</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {txns.map((t) => (
                <TableRow key={t.id}>
                  <TableCell className="font-mono text-xs">{t.txnNumber}</TableCell>
                  <TableCell>
                    <StatusBadge kind="inventory" value={t.type} />
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/products/${t.product.id}`}
                      className="font-medium hover:underline"
                    >
                      {t.product.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">{t.product.sku}</div>
                  </TableCell>
                  <TableCell className="text-sm">{t.warehouse.name}</TableCell>
                  <TableCell className="text-right">{formatNumber(t.quantity)} {t.unit ?? "（舊紀錄）"}</TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {t.eventKey?.startsWith('quantity-count:') ? '數量盤點' : t.reference ?? '-'}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {t.note ?? '-'}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDateTime(t.createdAt)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>
      </div>
    </>
  );
}
