import { operationalOrderWhere } from '@/lib/orders/test-visibility';
import { testOrderWhere } from '@/lib/orders/test-visibility';
import { OperationTabs } from '@/components/layout/operation-tabs';
import Link from 'next/link';
import { Suspense } from 'react';
import { prisma } from '@/lib/prisma';
import { PageHeader } from '@/components/shared/page-header';
import { SectionSkeleton } from '@/components/shared/page-skeleton';
import { ListPagination } from '@/components/shared/list-pagination';
import { OrderListTable } from '@/components/orders/order-list-table';
import { Button } from '@/components/ui/button';
import {
  hrefWithPage,
  ORDER_PAGE_SIZE,
  parsePage,
  totalPages,
} from '@/lib/list-pagination';
import { historicalOrderWhere, ORDER_LIST_INCLUDE } from '@/lib/order-list';
import { orderListVisibleWhere, orderWorkWhere, workbenchVisibleWhere, workbenchHref, omsSourceSearchWhere } from '@/lib/orders/oms-workbench';
import { mergeSearchWhere, orderSearchWhere } from '@/lib/site-search';
import { ORDER_SOURCE_KEYS, ORDER_SOURCE_TABS } from '@/lib/order-hub-kinds';
import { Plus } from 'lucide-react';
import { loadOrderWorkSummary } from '@/lib/orders/work-summary';
import { ShopifyReconcilePanel } from '@/components/orders/shopify-reconcile-panel';

const ORDER_SOURCES = ORDER_SOURCE_KEYS;
type SearchParams = { tests?: string; source?: string; status?: string; q?: string; page?: string; oms?: string; work?: string; deleted?: string; archived?: string };

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function OrdersTotalsFallback() {
  return (
    <div className="pb-1">
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border/70 bg-card p-1.5 min-[400px]:grid-cols-3 sm:flex sm:flex-wrap">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="h-10 flex-1 animate-pulse rounded-lg bg-muted/40 sm:w-28 sm:flex-none" />
        ))}
      </div>
    </div>
  );
}

function activeWorkFilter(searchParams: SearchParams) {
  if (searchParams.tests === 'true') return 'tests';
  if (searchParams.archived === 'true') return 'history';
  if ((searchParams.q ?? '').trim()) return 'all';
  if (searchParams.deleted === 'true') return 'all';
  if (searchParams.work) return searchParams.work;
  if (searchParams.oms === 'READY') return 'ready';
  if (searchParams.oms === 'FULFILLMENT_PENDING') return 'ready';
  if (searchParams.oms === 'FULFILLED') return 'done';
  if (searchParams.oms === 'issues' || searchParams.oms === 'NEW' || searchParams.oms === 'REVIEW') return 'now';
  return 'now';
}

async function OrdersWorkSummary({ active }: { active: string }) {
  const stages = await loadOrderWorkSummary(prisma);

  return (
    <nav aria-label="訂單工作階段" className="pb-1">
      {stages.some(stage => stage.count === null) ? <p role="status" className="mb-2 text-xs text-muted-foreground">訂單統計暫時無法取得，仍可切換工作階段。</p> : null}
      <div className="grid grid-cols-2 gap-1 rounded-xl border border-border/70 bg-card p-1.5 min-[400px]:grid-cols-3 sm:flex sm:flex-wrap">
        {stages.map((stage) => {
          const isActive = active === stage.key;
          return (
            <Link
              key={stage.key}
              href={`/orders?work=${stage.key}`}
              prefetch={false}
              aria-current={isActive ? 'page' : undefined}
              className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors sm:flex-1 sm:text-sm ${isActive ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <span>{stage.label}</span>
              <span className={`inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${isActive ? 'bg-primary-foreground/15 text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                {stage.count ?? '—'}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

async function OrdersTableSection({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const q = (searchParams.q ?? '').trim();
  const isSearching = q.length > 0;
  const activeWork = activeWorkFilter(searchParams);
  const where: Record<string, unknown> = { AND: [
    activeWork === 'tests' ? { deletedAt: null, ...testOrderWhere } : searchParams.archived === 'true'
      ? { AND: [historicalOrderWhere, operationalOrderWhere] }
      : isSearching || activeWork === 'all' || activeWork === 'cancelled'
      ? orderListVisibleWhere
      : searchParams.deleted === 'true'
        ? { deletedAt: { not: null } }
        : workbenchVisibleWhere,
    activeWork === 'tests' || searchParams.archived === 'true' || isSearching || activeWork === 'all' ? {} : orderWorkWhere(activeWork),
  ] };
  const sourceFilter =
    searchParams.source === 'restock' ? 'consignment' : searchParams.source;
  if (!isSearching && sourceFilter && (ORDER_SOURCES as readonly string[]).includes(sourceFilter)) {
    where.source = sourceFilter;
  }
  const activeStatuses = [
    'draft',
    'pending_review',
    'confirmed',
    'packed',
    'shipped',
    'delivered',
    'completed',
    'cancelled',
  ] as const;
  if (
    !isSearching &&
    searchParams.status &&
    (activeStatuses as readonly string[]).includes(
      searchParams.status as (typeof activeStatuses)[number],
    )
  ) {
    where.status = searchParams.status;
  }
  const searchClause = orderSearchWhere(q);
  if (searchClause) {
    Object.assign(where, mergeSearchWhere(where, { OR: [searchClause, omsSourceSearchWhere(q)] }));
  }

  const page = parsePage(searchParams.page);
  const pageSize = ORDER_PAGE_SIZE;

  const totalCount = await prisma.order.count({ where });
  const pages = totalPages(totalCount, pageSize);
  const safePage = Math.min(page, pages);
  const orders = await prisma.order.findMany({
      where,
      include: ORDER_LIST_INCLUDE,
      orderBy: activeWork === 'all' || activeWork === 'done' ? [{ orderedAt: 'desc' }, { id: 'desc' }] : [{ orderedAt: 'asc' }, { id: 'asc' }],
      skip: (safePage - 1) * pageSize,
      take: pageSize,
    });
  const filterState = {
    source: searchParams.source,
    status: searchParams.status,
    q: searchParams.q,
    work: activeWork, tests: searchParams.tests, deleted: searchParams.deleted, archived: searchParams.archived,
  };

  return (
    <div className="space-y-3">
      <div className="hidden sm:block"><ListPagination
        page={safePage}
        totalPages={pages}
        totalCount={totalCount}
        pageSize={pageSize}
        prevHref={
          safePage > 1 ? hrefWithPage('/orders', filterState, safePage - 1) : null
        }
        nextHref={
          safePage < pages ? hrefWithPage('/orders', filterState, safePage + 1) : null
        }
        label="筆訂單"
      /></div>
      <OrderListTable orders={orders} />
      {pages > 1 ? (
        <ListPagination
          page={safePage}
          totalPages={pages}
          totalCount={totalCount}
          pageSize={pageSize}
          prevHref={
            safePage > 1 ? hrefWithPage('/orders', filterState, safePage - 1) : null
          }
          nextHref={
            safePage < pages ? hrefWithPage('/orders', filterState, safePage + 1) : null
          }
          label="筆訂單"
        />
      ) : null}
    </div>
  );
}

export default async function OrdersPage(
  props: {
    searchParams: Promise<SearchParams>;
  }
) {
  const searchParams = await props.searchParams;
  const activeWork = activeWorkFilter(searchParams);
  return (
    <>
      <PageHeader
        tone="orders"
        title="訂單"
        compact
        actions={
          <Button size="sm" asChild>
            <Link href="/orders/new">
              <Plus className="mr-1 h-4 w-4" />
              新增訂單
            </Link>
          </Button>
        }
      />

      <OperationTabs section="orders" active="全部訂單" />
      <div className="space-y-3 p-3 sm:p-6">
        <Suspense fallback={<OrdersTotalsFallback />}><OrdersWorkSummary active={activeWork} /></Suspense>
        <form action="/orders" className="flex gap-2" role="search">
          <input name="q" aria-label="搜尋訂單" placeholder="訂單編號、姓名或電話" defaultValue={searchParams.q ?? ''} className="min-h-11 min-w-0 flex-1 rounded-lg border bg-card px-3 text-sm" />
          <Button type="submit" variant="outline" className="min-h-11">搜尋</Button>
          {searchParams.q ? <Button asChild variant="ghost" className="min-h-11"><Link href="/orders">清除</Link></Button> : null}
        </form>
        {searchParams.q ? <p className="text-xs text-muted-foreground">搜尋全部一般訂單（不受來源與階段篩選限制）</p> : null}
        <div className="flex flex-wrap items-start justify-between gap-2 border-y py-2">
          <details className="relative">
            <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-lg border bg-card px-3 text-sm font-medium">
              來源：{ORDER_SOURCE_TABS.find((item) => item.key === (searchParams.source ?? ''))?.label ?? '全部'}
            </summary>
            <div className="absolute left-0 top-11 z-30 min-w-36 space-y-1 rounded-xl border bg-card p-2 shadow-lg">
              {ORDER_SOURCE_TABS.map((source) => <Link key={source.key || 'all'} href={workbenchHref(searchParams, { source: source.key, page: undefined })} className="block rounded-lg px-3 py-2 text-sm hover:bg-muted">{source.label}</Link>)}
            </div>
          </details>
          <details className="relative ml-auto">
            <summary className="inline-flex min-h-11 cursor-pointer list-none items-center rounded-lg border bg-card px-3 text-sm font-medium">同步與管理</summary>
            <div className="absolute right-0 top-11 z-30 w-[min(90vw,28rem)] space-y-3 rounded-xl border bg-card p-4 shadow-lg">
              <Suspense fallback={null}><ShopifyReconcilePanel /></Suspense>
              <div className="grid grid-cols-2 gap-2 border-t pt-3 text-sm">
                <Link className="rounded-lg border px-3 py-2 hover:bg-muted" href="/orders?work=all">全部訂單</Link>
                <Link className="rounded-lg border px-3 py-2 hover:bg-muted" href="/orders?archived=true">歷史訂單</Link>
              </div>
              <Link className="block text-sm text-info hover:underline" href="/orders?tests=true">測試訂單</Link>
              <Link className="block text-sm text-info hover:underline" href="/orders?deleted=true">查看已移出的訂單</Link>
            </div>
          </details>
        </div>
        {activeWork === 'tests' && <p className="rounded-lg bg-amber-50 p-3 text-sm text-black">測試訂單已從日常清單分開，原始紀錄保留。<Link className="underline" href="/orders?work=all">返回一般訂單</Link></p>}
        {searchParams.deleted === 'true' ? <p className="text-sm">目前顯示已移出的訂單 · <Link className="underline" href="/orders">返回一般清單</Link></p> : null}
        {searchParams.archived === 'true' ? <p className="text-sm">目前顯示歷史訂單；原始金額、付款與出貨資料均保留。 · <Link className="underline" href="/orders">返回工作清單</Link></p> : null}

        <Suspense
          key={JSON.stringify(searchParams)}
          fallback={<SectionSkeleton rows={8} />}
        >
          <OrdersTableSection searchParams={searchParams} />
        </Suspense>
      </div>
    </>
  );
}
