import { Suspense } from 'react';
import Link from 'next/link';
import {
  FilePlus,
  PackagePlus,
  ShoppingCart,
  Store,
  ClipboardCheck,
  Calculator,
  ChevronRight,
  Home,
  Package,
  ClipboardList,
  BarChart3,
} from 'lucide-react';
import { getDashboardData } from '@/features/dashboard/queries';
import { loadDashboardProcurement } from '@/lib/inventory/load-dashboard-procurement';
import { countReviewInbox, reviewInboxTotal } from '@/lib/reviews/inbox';
import { pendingQueueCounts } from '@/lib/orders/pending-queue-counts';
import { taipeiDateInput, taipeiTodayRange } from '@/lib/taipei-date';
import { formatCurrency } from '@/lib/format';
import { visibleDashboardActions, type DashboardAction } from '@/lib/dashboard-action-visibility';
import { getCurrentUser } from '@/lib/auth';
import { getPersonalWorkPreview } from '@/lib/dashboard-tasks';
import { kanbanStages, roleForName } from '@/lib/team-work';

const shortcuts = [
  ['新增訂單', '/orders/new', FilePlus],
  ['新增商品', '/products/new', PackagePlus],
  ['採購入庫', '/inventory/purchases/new', ShoppingCart],
  ['店家補貨', '/merchants/restock', Store],
  ['商品健檢', '/products/health', ClipboardCheck],
  ['寄賣結算', '/merchants/settlements', Calculator],
] as const;
const card = 'rounded-2xl border bg-card p-4 shadow-sm';
const detail = '/dashboard?view=operations&detail=1#';

async function readPanel<T>(name: string, read: () => Promise<T>) {
  try {
    return await read();
  } catch (err) {
    console.error('[operations-home]', name, (err as { code?: string })?.code ?? 'unavailable');
    return null;
  }
}
type Metrics = ReturnType<typeof loadMetrics>;
function loadMetrics() {
  return readPanel('metrics', getDashboardData);
}
function Loading({ title }: { title: string }) {
  return (
    <div role="status" className={card}>
      {title}載入中…
    </div>
  );
}

const dashboardTabs = [
  ['home', '今日營運', '/dashboard'],
  ['operations', '今日工作', '/dashboard?view=operations'],
  ['directory', '工作入口', '/dashboard?view=directory'],
  ['insights', '營運數據', '/dashboard?view=insights'],
] as const;

export function DashboardHeader({ active, title, action = false }: {
  active: typeof dashboardTabs[number][0];
  title: string;
  action?: boolean;
}) {
  const mobileLinks = [
    ['主頁', '/dashboard', Home],
    ['商品', '/products', Package],
    ['訂單', '/orders', ClipboardList],
    ['報表', '/dashboard?view=insights', BarChart3],
  ] as const;
  return <>
    <div className="hq-dashboard-header">
      <div className="hq-dashboard-heading">
        <div className="min-w-0">
          <h1>{title}</h1>
          <p>{new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date())}</p>
        </div>
        {action && <Link prefetch={false} href="/orders/new" className="hq-dashboard-primary"><FilePlus size={17} aria-hidden /> 新增訂單</Link>}
      </div>
      <nav aria-label="Dashboard 顯示模式" className="hq-dashboard-tabs">
        {dashboardTabs.map(([key, label, href]) => <Link key={key} href={href} prefetch={false} aria-current={active === key ? 'page' : undefined}>{label}</Link>)}
      </nav>
    </div>
    <nav aria-label="手機快捷導覽" className="hq-mobile-dock">
      {mobileLinks.map(([label, href, Icon]) => <Link key={href} href={href} prefetch={false} aria-current={(label === '主頁' && active !== 'insights') || (label === '報表' && active === 'insights') ? 'page' : undefined}><Icon size={20} aria-hidden /><span>{label}</span></Link>)}
    </nav>
  </>;
}

export function OperationsHome() {
  const metrics = loadMetrics();
  return (
    <div className="hq-dashboard-shell">
      <DashboardHeader active="home" title="今日營運" action />
      <div className="hq-home-grid">
        <Suspense fallback={<div className="hq-home-actions"><Loading title="需要處理" /></div>}><Tasks metrics={metrics} /></Suspense>
        <Suspense fallback={<div className="hq-home-team"><Loading title="今日工作" /></div>}><PersonalWork /></Suspense>
        <div className="hq-home-summary">
          <Suspense fallback={<Loading title="營運摘要" />}><Summary metrics={metrics} /></Suspense>
        </div>
      </div>
      <section className="hq-dashboard-panel">
        <h2>快速操作</h2>
        <div className="hq-quick-actions">
          {shortcuts.map(([title, href, Icon]) => <Link prefetch={false} key={title} href={href}><Icon size={18} aria-hidden />{title}</Link>)}
        </div>
      </section>
      <details className="hq-dashboard-panel">
        <summary className="cursor-pointer font-semibold">銷售趨勢與熱銷商品</summary>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <Suspense fallback={<Loading title="銷售趨勢" />}><Trends metrics={metrics} /></Suspense>
        </div>
      </details>
    </div>
  );
}

const dueFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });

async function PersonalWork() {
  const result = await readPanel('personal-work', async () => {
    const session = await getCurrentUser();
    if (!session) return null;
    const viewer = { id: session.userId, name: session.name, role: roleForName(session.name) };
    return { name: viewer.name, ...await getPersonalWorkPreview(viewer) };
  });
  if (!result) return <div className="hq-home-team">
    <section className="hq-dashboard-panel">
      <h2>今日工作</h2>
      <p role="status" className="py-2 text-sm text-muted-foreground">個人任務暫時無法載入。</p>
      <Link prefetch={false} href="/dashboard?view=operations" className="hq-outline-action">開啟我的工作看板</Link>
    </section>
  </div>;
  if (result.total === 0) return null;
  return <div className="hq-home-team">
    <section className="hq-dashboard-panel" aria-label="我的今日工作">
      <div className="hq-personal-heading">
        <h2>今日工作 · {result.name}</h2>
        <span className="text-sm text-muted-foreground">{result.total} 項待辦</span>
      </div>
      <ul className="hq-personal-list">
        {result.rows.map(task => <li className="hq-personal-row" key={task.id}>
          <div className="min-w-0">
            <p className="font-semibold break-words">{task.title}</p>
            <p className="hq-personal-task-meta">
              <span className={task.overdue ? 'hq-overdue' : undefined}>
                {task.overdue ? '逾期 · ' : ''}{task.dueDate ? dueFormat.format(task.dueDate) : '未排期限'}
              </span>
              <span>{kanbanStages.find(stage => stage.key === task.status)?.label ?? task.status}</span>
            </p>
          </div>
        </li>)}
      </ul>
      <div className="hq-personal-footer">
        <Link prefetch={false} href="/dashboard?view=operations" className="hq-outline-action">我的工作看板{result.total > result.rows.length ? '（查看全部）' : ''}<ChevronRight size={16} aria-hidden /></Link>
        <Link prefetch={false} href="/dashboard?view=operations&role=all" className="hq-work-board-link">團隊看板</Link>
      </div>
    </section>
  </div>;
}

async function Summary({ metrics }: { metrics: Metrics }) {
  const data = await metrics;
  if (!data?.kpis)
    return (
      <div className={card}>
        營運數據暫時無法載入。
        <a className="underline" href="/dashboard">
          重新整理
        </a>
      </div>
    );
  const today = data.revenueTrend?.find((d) => d.date === taipeiDateInput());
  return (
    <section className="hq-dashboard-panel hq-summary-panel">
      <h2>營運摘要</h2>
      <div className="hq-summary-grid">
      {[
        ['今日營收', today ? formatCurrency(today.total) : '—'],
        ['本月營收', formatCurrency(data.kpis.monthRevenue)],
        ['待結算金額', formatCurrency(data.kpis.pendingSettlementAmount)],
        ['今日訂單', data.kpis.todayOrderCount + ' 筆'],
      ].map(([label, value]) => (
        <Link
          key={label}
          prefetch={false}
          href={
            label === '待結算金額'
              ? '/settlements'
              : label === '今日訂單'
                ? '/orders'
                : '/dashboard?view=insights'
          }
          className="hq-summary-item"
        >
          <span>{label}</span>
          <strong>{value}</strong>
        </Link>
      ))}
      </div>
    </section>
  );
}
async function Tasks({ metrics }: { metrics: Metrics }) {
  // Let reporting release its connections before starting the inventory snapshot.
  const [reviews, queue, stock] = await Promise.all([
    readPanel('reviews', countReviewInbox),
    readPanel('queue', pendingQueueCounts),
    metrics.then(() => readPanel('inventory', loadDashboardProcurement)),
  ]);
  const primary: DashboardAction[] = [
    ['今日', '待審核', reviews ? reviewInboxTotal(reviews) : undefined, '筆', '/reviews'],
    ['緊急', '待出貨', queue?.pendingCount, '筆', '/shipments?status=pending'],
  ];
  const extra: DashboardAction[] = [];
  if (stock) {
    const { end } = taipeiTodayRange();
    primary.push(
      ['今日', '待收貨', stock.purchases.length, '張', '/inventory/purchases?view=pending'],
      ['緊急', '需補貨', stock.reorderAlerts.orderNow.length, '項', detail + 'purchase-now'],
    );
    extra.push(
      ['緊急', '採購到期提醒', stock.purchases.filter(p => p.remindFromDate <= end).length, '張', detail + 'purchase-incoming'],
      ['今日', '現做需求（含待確認）', stock.production.complete || stock.production.rows.length > 0 ? stock.production.rows.length : undefined, '筆', detail + 'production-demand'],
      ['本週', '主倉盤點', stock.reorderAlerts.stocktake.length, '項', detail + 'purchase-count'],
      ['本週', '店家補貨提醒', stock.merchantStockCount, '項', detail + 'purchase-merchant'],
    );
  }
  const visible = visibleDashboardActions(primary, extra, !stock);
  if (!visible.showPanel) return null;
  return (
    <div className="hq-home-actions">
      <section className="hq-dashboard-panel hq-today-action-panel">
        <h2>需要處理</h2>
        <div className="divide-y">
          <TaskRows tasks={visible.primary} />
          {!stock && <p role="status" className="py-4 text-sm">
            製作與庫存暫時無法載入。 <a className="underline" href="/dashboard">重試</a>
          </p>}
          {visible.extra.length > 0 && <details className="hq-more-actions" open={visible.primary.length === 0}>
            <summary>查看製作、盤點及其他提醒</summary>
            <div className="divide-y"><TaskRows tasks={visible.extra} /></div>
          </details>}
        </div>
      </section>
    </div>
  );
}

function TaskRows({ tasks }: { tasks: readonly DashboardAction[] }) {
  return (
    <>
      {tasks.map(([tag, title, count, unit, href]) => (
        <Link prefetch={false} key={title} href={href} className="hq-action-row">
          <span className={
            'hq-action-status rounded px-2 py-1 text-xs ' +
            (count === undefined || tag === '本週' ? 'bg-muted'
              : tag === '緊急' ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900')
          }>
            {count === undefined ? '待查' : tag}
          </span>
          <span className="hq-action-title">{title}</span>
          <span className="hq-action-count">{count === undefined ? '暫無資料' : count + ' ' + unit}</span>
          <ChevronRight size={16} aria-hidden />
        </Link>
      ))}
    </>
  );
}
async function Trends({ metrics }: { metrics: Metrics }) {
  const data = await metrics;
  if (!data?.revenueTrend?.length || !data.topProducts) return null;
  const days = data.revenueTrend.slice(-7);
  const max = Math.max(1, ...days.map((d) => d.total));
  const points = days.map(({ total }, i) => [12 + i * 96, 142 - (total / max) * 130]);
  return (
    <>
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
    </>
  );
}
