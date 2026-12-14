import Link from 'next/link';
import {
  FilePlus,
  PackagePlus,
  ShoppingCart,
  Store,
  ClipboardCheck,
  Calculator,
  ChevronRight,
} from 'lucide-react';
import { getDashboardData } from '@/features/dashboard/queries';
import { loadDashboardProcurement } from '@/lib/inventory/load-dashboard-procurement';
import { countReviewInbox, reviewInboxTotal } from '@/lib/reviews/inbox';
import { pendingQueueCounts } from '@/lib/orders/pending-queue-counts';
import { taipeiDateInput, taipeiTodayRange } from '@/lib/taipei-date';
import { formatCurrency } from '@/lib/format';

const shortcuts = [
  ['新增訂單', '/orders/new', FilePlus],
  ['新增商品', '/products/new', PackagePlus],
  ['採購入庫', '/inventory/purchases/new', ShoppingCart],
  ['店家補貨', '/merchants/restock', Store],
  ['商品健檢', '/products/health', ClipboardCheck],
  ['寄賣結算', '/merchants/settlements', Calculator],
] as const;
const card = 'rounded-2xl border bg-card p-4 shadow-sm';
const detail = '/dashboard?view=operations#';

export async function OperationsHome() {
  const [data, stock, reviews, queue] = await Promise.all([
    getDashboardData(),
    loadDashboardProcurement(),
    countReviewInbox(),
    pendingQueueCounts(),
  ]);
  const days = data.revenueTrend.slice(-7);
  const max = Math.max(1, ...days.map((d) => d.total));
  const points = days.map(({ total }, i) => [12 + i * 96, 142 - (total / max) * 130]);
  const today = days.find((d) => d.date === taipeiDateInput());
  const { end } = taipeiTodayRange();
  const tasks = [
    ['緊急', '待出貨', queue.pendingCount, '筆', '/shipments?status=pending'],
    [
      '緊急',
      '採購到期提醒',
      stock.purchases.filter((p) => p.remindFromDate <= end).length,
      '張',
      detail + 'purchase-incoming',
    ],
    ['今日', '待審核', reviewInboxTotal(reviews), '筆', '/reviews'],
    ['今日', '現做需求（含待確認）', stock.production.rows.length, '筆', detail + 'production-demand'],
    ['本週', '主倉盤點', stock.reorderAlerts.stocktake.length, '項', detail + 'purchase-count'],
    ['本週', '店家補貨提醒', stock.merchantStockCount, '項', detail + 'purchase-merchant'],
  ] as const;
  return (
    <div className="mx-auto max-w-[1500px] space-y-4 p-3 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-black">今日營運</h1>
        <span className="text-sm">
          {new Intl.DateTimeFormat('zh-TW', {
            timeZone: 'Asia/Taipei',
            month: 'long',
            day: 'numeric',
            weekday: 'short',
          }).format(new Date())}
        </span>
        <Link href="/dashboard?view=operations" className="ml-auto text-sm underline">
          今日工作
        </Link>
        <Link href="/dashboard?view=insights" className="text-sm underline">
          營運數據
        </Link>
        <Link className="rounded-lg bg-[#ffcf19] px-4 py-2 font-bold text-black" href="/orders/new">
          ＋ 新增訂單
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[
          ['今日營收', today ? formatCurrency(today.total) : '—'],
          ['本月營收', formatCurrency(data.kpis.monthRevenue)],
          ['待結算金額', formatCurrency(data.kpis.pendingSettlementAmount)],
          ['今日訂單', data.kpis.todayOrderCount + ' 筆'],
        ].map(([label, value]) => (
          <Link
            key={label}
            href={
              label === '待結算金額'
                ? '/settlements'
                : label === '今日訂單'
                  ? '/orders'
                  : '/dashboard?view=insights'
            }
            className={card + ' hover:border-amber-400'}
          >
            <span className="text-sm font-bold">{label}</span>
            <strong className="mt-2 block break-words text-lg tabular-nums sm:text-2xl">{value}</strong>
          </Link>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <section className={card}>
          <h2 className="mb-2 text-xl font-bold">待辦事項</h2>
          <div className="divide-y">
            {tasks.map(([tag, title, count, unit, href]) => (
              <Link
                prefetch={false}
                key={title}
                href={href}
                className="flex min-h-11 items-center gap-3 py-2 text-sm font-semibold hover:bg-muted"
              >
                <span
                  className={
                    'rounded px-2 py-1 text-xs ' +
                    (!count || tag === '本週'
                      ? 'bg-muted'
                      : tag === '緊急'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-900')
                  }
                >
                  {count ? tag : '完成'}
                </span>
                {title}
                <span className="ml-auto">
                  {count} {unit}
                </span>
                <ChevronRight size={16} />
              </Link>
            ))}
          </div>
        </section>
        <section className={card + ' flex flex-col'}>
          <h2 className="mb-3 text-xl font-bold">快速操作</h2>
          <div className="grid flex-1 grid-cols-2 gap-2">
            {shortcuts.map(([title, href, Icon]) => (
              <Link
                prefetch={false}
                key={title}
                href={href}
                className="flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl bg-amber-50 text-sm font-semibold text-black hover:bg-amber-100"
              >
                <Icon />
                {title}
              </Link>
            ))}
          </div>
        </section>
        <section className={card + ' min-w-0'}>
          <h2 className="text-xl font-bold">近七天營收</h2>
          <svg viewBox="0 0 600 155" className="mt-3 w-full" aria-hidden="true">
            {[12, 55, 98, 142].map((y) => (
              <path key={y} d={'M0 ' + y + 'h600'} stroke="currentColor" opacity=".12" />
            ))}
            <polyline
              fill="none"
              stroke="#edb500"
              strokeWidth="4"
              points={points.map((p) => p.join(',')).join(' ')}
            />
            {points.map(([x, y]) => (
              <circle key={x} cx={x} cy={y} r={5} stroke="#edb500" fill="white" strokeWidth={3} />
            ))}
          </svg>
          <div className="flex justify-between gap-1 overflow-x-auto text-xs">
            {days.map((d) => (
              <div key={d.date}>
                {d.date.slice(5)}
                <b className="block">{d.total.toLocaleString('zh-TW')}</b>
              </div>
            ))}
          </div>
        </section>
        <section className={card}>
          <h2 className="text-xl font-bold">近 30 天熱銷商品</h2>
          {data.topProducts.slice(0, 3).map((p, i) => (
            <div key={i} className="flex items-center gap-3 border-b py-4 text-sm font-semibold">
              <span className="rounded bg-[#ffcf19] px-2 py-1 text-black">{i + 1}</span>
              {p.name}
              <span className="ml-auto whitespace-nowrap">{p.quantity} 件</span>
            </div>
          ))}
          {!data.topProducts.length && <p>尚無銷售資料</p>}
        </section>
      </div>
    </div>
  );
}
