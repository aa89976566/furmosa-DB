import { OperationTabs } from '@/components/layout/operation-tabs';
import './dashboard-reference.css';
import { WorkDirectory } from '@/components/dashboard/work-directory';
import { boardLinks } from '@/lib/work-directory';
import { resolveTaskView, roleForName, type TaskView } from '@/lib/team-work';
import { redirect } from 'next/navigation';
import { DashboardTodayTasks } from '@/components/dashboard/dashboard-today-tasks';
import { DashboardHeader, OperationsHome } from '@/components/dashboard/operations-home';
import Link from 'next/link';
import nextDynamic from 'next/dynamic';
import { Suspense } from 'react';
import { PurchaseWork } from '@/components/orders/purchase-work';
import { OmsDashboard } from '@/components/orders/oms-dashboard';
import { getKanbanTasks, getTaskAssignees, getTodayTasksForDashboard } from '@/lib/dashboard-tasks';
import { getDashboardData } from '@/features/dashboard/queries';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { loadReceivingWork } from '@/lib/inventory/vendor-receiving-work';
import { DashboardBodyFallback, DashboardBodySection, DashboardTasksFallback } from './dashboard-stream';

const WorkbenchEntry = nextDynamic(() => import('@/components/dashboard/workbench-entry').then((module) => module.WorkbenchEntry));

export const dynamic = 'force-dynamic';

type DashboardPageProps = { searchParams: Promise<{ view?: string; role?: string; detail?: string; history?: string }> };

export default async function DashboardPage(props: DashboardPageProps) {
  const searchParams = await props.searchParams;
  if (!searchParams.view || (searchParams.view === 'workbench' && !searchParams.role)) {
    return <Suspense fallback={<DashboardTasksFallback />}><OperationsHome /></Suspense>;
  }
  const directory = searchParams.view === 'directory';
  const taskView = resolveTaskView(searchParams.role);
  const history = searchParams.history === '1';
  const boards = boardLinks(process.env.HQ_TRELLO_BOARDS);
  const insights = searchParams.view === 'insights';
  const workbench = process.env.HQ_WORKBENCH_PREVIEW === 'true' && searchParams.view === 'workbench';
  const [todayTasks, dashboardData, assignees] = workbench
    ? await Promise.all([getTodayTasksForDashboard(), getDashboardData(), getTaskAssignees()])
    : [[], null, []];
  return <div className="hq-dashboard-shell">
    <DashboardHeader active={directory ? 'directory' : insights ? 'insights' : 'operations'}
      title={directory ? '工作入口' : insights ? '營運數據' : workbench ? '角色工作台預覽' : '今日工作'} />
    <div className="hq-dashboard-content">
      {insights && <OperationTabs section="finance" active="營運數據" />}
      {!directory && !insights && !workbench && <Suspense fallback={<p>團隊待辦載入中…</p>}>
        <TeamTasks view={taskView} boards={boards} history={history} />
      </Suspense>}
      {directory ? <WorkDirectory boards={boards} /> : insights
        ? <Suspense fallback={<DashboardBodyFallback />}><DashboardBodySection /></Suspense>
        : workbench
          ? <><RoleSwitcher activeRole={searchParams.role} /><WorkbenchEntry initialRole={searchParams.role} initialTasks={todayTasks} assignees={assignees} kpis={dashboardData?.kpis ?? null} /></>
          : ((taskView === 'all' && !history) || searchParams.detail === '1') ? <details className="rounded-2xl border bg-card px-4 py-3" id="operations-details" open={searchParams.detail === '1'}>
              <summary className="min-h-11 cursor-pointer py-2 font-semibold">查看採購、訂單及庫存的完整營運明細</summary>
              <div className="space-y-5 pt-4">
                <Suspense fallback={null}><PurchaseWork today /></Suspense>
                <Suspense fallback={<DashboardTasksFallback />}><OmsDashboard /></Suspense>
              </div>
            </details> : null}
      {workbench && <Suspense fallback={null}><PurchaseWork today /></Suspense>}
    </div>
  </div>;
}

async function TeamTasks({ view, boards, history }: { view: TaskView; boards: string[]; history: boolean }) {
  const session = await getCurrentUser();
  if (!session) redirect('/login?next=%2Fdashboard%3Fview%3Doperations');
  const viewer = { id: session.userId, name: session.name, role: roleForName(session.name) };
  const effectiveRole = view === 'mine' ? viewer.role : view === 'all' ? null : view;
  const receiving = effectiveRole === 'cc' && <Suspense fallback={<p role="status">正在核對叫貨批次…</p>}>
    <ReceivingWork />
  </Suspense>;
  try {
    const [tasks, assignees] = await Promise.all([getKanbanTasks(history), getTaskAssignees()]);
    return <DashboardTodayTasks key={view + ':' + String(history)} view={view} viewer={viewer} tasks={tasks} assignees={assignees} boards={boards} history={history} receiving={receiving} />;
  } catch {
    return <>{receiving}<p role="alert">暫時無法載入任務，請稍後重新整理。</p></>;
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
