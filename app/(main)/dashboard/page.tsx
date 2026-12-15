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
import { DashboardBodyFallback, DashboardBodySection, DashboardTasksFallback } from './dashboard-stream';

const WorkbenchEntry = nextDynamic(() => import('@/components/dashboard/workbench-entry').then((module) => module.WorkbenchEntry));

export const dynamic = 'force-dynamic';

type DashboardPageProps = { searchParams: Promise<{ view?: string; role?: string }> };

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
      description={directory ? '選擇要處理的事，右側標示在哪個系統操作。' : insights ? '看懂近期營運變化，需要時再深入完整報表。' : workbench ? '用自己的工作視角開始今天，資料仍來自同一套 HQ。' : '先看全公司進度，點人名查看個人分工。'}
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
          : role ? null : <>
              <Suspense fallback={null}><PurchaseWork today /></Suspense>
              <Suspense fallback={<DashboardTasksFallback />}><OmsDashboard /></Suspense>
            </>}
      {workbench && <Suspense fallback={null}><PurchaseWork today /></Suspense>}
    </main>
  </>;
}

async function TeamTasks({ role, boards }: { role: RoleKey | null; boards: string[] }) {
  try {
    const tasks = await getTodayTasksForDashboard();
    return <DashboardTodayTasks key={role ?? "all"} selected={role} tasks={tasks} boards={boards} />;
  } catch {
    return <Link href="/tasks" className="underline">暫時無法載入今日任務，開啟任務看板</Link>;
  }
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
