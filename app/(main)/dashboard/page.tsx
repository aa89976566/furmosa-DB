import { OperationTabs } from '@/components/layout/operation-tabs';
import './dashboard-reference.css';
import { WorkDirectory } from '@/components/dashboard/work-directory';
import { boardLinks } from '@/lib/work-directory';
import { isRole, type RoleKey } from '@/lib/team-work';
import { DashboardTodayTasks } from '@/components/dashboard/dashboard-today-tasks';
import { OperationsHome } from '@/components/dashboard/operations-home';
import Link from 'next/link';
import nextDynamic from 'next/dynamic';
import { Suspense } from 'react';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { Button } from '@/components/ui/button';
import { PurchaseWork } from '@/components/orders/purchase-work';
import { OmsDashboard } from '@/components/orders/oms-dashboard';
import { getTaskAssignees, getTodayTasksForDashboard } from '@/lib/dashboard-tasks';
import { getDashboardData } from '@/features/dashboard/queries';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { loadReceivingWork } from '@/lib/inventory/vendor-receiving-work';
import { DashboardBodyFallback, DashboardBodySection, DashboardTasksFallback } from './dashboard-stream';

const WorkbenchEntry = nextDynamic(() => import('@/components/dashboard/workbench-entry').then((module) => module.WorkbenchEntry));

export const dynamic = 'force-dynamic';

type DashboardPageProps = { searchParams: Promise<{ view?: string; role?: string; detail?: string }> };

export default async function DashboardPage(props: DashboardPageProps) {
  const searchParams = await props.searchParams;
  if (!searchParams.view || (searchParams.view === 'workbench' && !searchParams.role)) {
    return <Suspense fallback={<DashboardTasksFallback />}><OperationsHome /></Suspense>;
  }
  const directory = searchParams.view === 'directory';
  const role = isRole(searchParams.role) ? searchParams.role : null;
  const boards = boardLinks(process.env.HQ_TRELLO_BOARDS);
  const insights = searchParams.view === 'insights';
  const workbench = process.env.HQ_WORKBENCH_PREVIEW === 'true' && searchParams.view === 'workbench';
  const [todayTasks, dashboardData, assignees] = workbench
    ? await Promise.all([getTodayTasksForDashboard(), getDashboardData(), getTaskAssignees()])
    : [[], null, []];
  return <>
    <PageHeader tone="overview" title={directory ? '工作入口' : insights ? '財務與報表' : workbench ? '角色工作台預覽' : '今日工作'}
      description={directory ? '選擇要處理的事，右側標示在哪個系統操作。' : insights ? '看懂近期營運變化，需要時再深入完整報表。' : workbench ? '用自己的工作視角開始今天，資料仍來自同一套 HQ。' : '切換角色，查看今天的工作與操作入口。'}
      actions={directory ? <Link className="text-sm font-bold underline" href="/dashboard">回營運首頁</Link> : workbench ? <Button size="sm" variant="outline" asChild><Link href="/dashboard?view=insights">看營運數據</Link></Button> : <Button size="sm" asChild><Link href="/orders/new"><Plus className="mr-1 h-4 w-4" />新增訂單</Link></Button>} />
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-5 sm:px-6 sm:py-7">
      {insights ? <OperationTabs section="finance" active="營運數據" /> : <nav aria-label="Dashboard 顯示模式" className="flex flex-wrap gap-4 text-sm font-semibold">
        <Link aria-current={!directory && !workbench ? 'page' : undefined} href="/dashboard?view=operations" className="flex items-center">今日工作</Link>
        <Link aria-current={directory ? 'page' : undefined} href="/dashboard?view=directory" className="flex items-center">工作入口</Link>
        <Link href="/tasks" className="flex items-center">任務看板</Link>
        <Link href="/dashboard?view=insights" className="flex items-center">營運數據</Link>
      </nav>}
      {!directory && !insights && !workbench && <Suspense fallback={<p>團隊待辦載入中…</p>}>
        <TeamTasks role={role} boards={boards} />
      </Suspense>}
      {directory ? <WorkDirectory boards={boards} /> : insights
        ? <Suspense fallback={<DashboardBodyFallback />}><DashboardBodySection /></Suspense>
        : workbench
          ? <><RoleSwitcher activeRole={searchParams.role} /><WorkbenchEntry initialRole={searchParams.role} initialTasks={todayTasks} assignees={assignees} kpis={dashboardData?.kpis ?? null} /></>
          : role ? null : <details className="rounded-2xl border bg-card px-4 py-3" id="operations-details" open={searchParams.detail === '1'}>
              <summary className="min-h-11 cursor-pointer py-2 font-semibold">查看採購、訂單及庫存的完整營運明細</summary>
              <div className="space-y-5 pt-4">
                <Suspense fallback={null}><PurchaseWork today /></Suspense>
                <Suspense fallback={<DashboardTasksFallback />}><OmsDashboard /></Suspense>
              </div>
            </details>}
      {workbench && <Suspense fallback={null}><PurchaseWork today /></Suspense>}
    </main>
  </>;
}

async function TeamTasks({ role, boards }: { role: RoleKey | null; boards: string[] }) {
  const receiving = role === 'cc' && <Suspense fallback={<p role="status">正在核對叫貨批次…</p>}>
    <ReceivingWork />
  </Suspense>;
  try {
    const tasks = await getTodayTasksForDashboard();
    return <DashboardTodayTasks key={role ?? "all"} selected={role} tasks={tasks} boards={boards} receiving={receiving} />;
  } catch {
    return <>{receiving}<Link href="/tasks" className="underline">暫時無法載入今日任務，開啟任務看板</Link></>;
  }
}

async function ReceivingWork() {
  const warning = <p role="alert" className="text-sm">無法完整讀取收貨進度，請到
    <Link prefetch={false} className="inline-flex min-h-11 items-center font-bold underline" href="/inventory/supply?tab=vendors">合併叫貨</Link>核對原批次。</p>;
  try {
    const session = await getCurrentUser();
    const work = await loadReceivingWork(prisma, session?.userId);
    if (!work) return null;
    const { rows, incomplete } = work;
    const renderRows = (items: typeof rows) => <ul className="divide-y">{items.map(row =>
      <li key={row.href}>
        <a href={row.href} className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm hover:underline [overflow-wrap:anywhere]">
          <span>{row.vendor} · {row.number}</span>
          <strong>{row.action} <span aria-hidden>→</span></strong>
        </a>
      </li>)}</ul>;
    return <section aria-label="叫貨批次收貨進度" className="rounded-2xl border bg-card px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 className="font-bold">收貨與入庫{!incomplete && rows.length > 0 && ' · ' + rows.length + ' 批待處理'}</h2>
        <Link prefetch={false} href="/inventory/purchases?view=pending" className="inline-flex min-h-11 items-center text-sm underline">查待收貨採購單</Link>
      </div>
      {incomplete && warning}
      {!incomplete && rows.length === 0 && <p className="pb-2 text-sm text-muted-foreground">已寄出的叫貨批次目前沒有待點收或入庫的項目。</p>}
      {renderRows(rows.slice(0, 3))}
      {rows.length > 3 && <details><summary className="cursor-pointer py-3 text-sm font-bold">查看其他 {rows.length - 3} 批</summary>
        {renderRows(rows.slice(3))}
      </details>}
    </section>;
  } catch { return warning; }
}

function RoleSwitcher({ activeRole }: { activeRole?: string }) {
  const roles = [
    ['ming', 'Ming'],
    ['cc', 'CC'],
    ['jia-jun', '佳君'],
    ['jie-xin', '潔心'],
  ];
  return <nav aria-label="切換工作視角" className="flex flex-wrap gap-2">{roles.map(([key, label]) => <Link key={key} href={`/dashboard?view=workbench&role=${key}`} className={`rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${activeRole === key || (!activeRole && key === 'ming') ? 'border-foreground bg-foreground text-background' : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'}`}>{label}</Link>)}</nav>;
}
