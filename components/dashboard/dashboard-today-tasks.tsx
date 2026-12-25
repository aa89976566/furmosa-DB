'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CalendarClock, ChevronDown, GripVertical, Loader2, Plus, Trash2 } from 'lucide-react';
import { createTodayTask, deleteTodayTask, moveKanbanTask, setKanbanOwner } from '@/app/(main)/dashboard/task-actions';
import type { TaskAssignee, TodayTaskRow } from '@/lib/dashboard-tasks';
import { confirmKanbanStage, inTaskView, isKanbanStage, isRole, kanbanStages, pruneConfirmedKanbanStages, reconcileConfirmedKanbanStage, referenceRole, roles, team, type ConfirmedKanbanStages, type KanbanStage, type TaskView, type TaskViewer } from '@/lib/team-work';
import { TeamRoleTitle, TeamWorkLinks } from './friendly-role-dashboard';
import { StatusBadge } from '@/components/shared/status-badge';
import { taskTypeLabel } from '@/lib/labels';

const dateFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });

function ownerValue(task: TodayTaskRow) {
  const role = referenceRole(task.reference);
  return task.assignee ? 'user:' + task.assignee.id : role ? 'role:' + role : '';
}
function parseOwner(value: string) {
  const role = value.slice(5);
  return { role: value.startsWith('role:') && isRole(role) ? role : null, assigneeId: value.startsWith('user:') ? value.slice(5) : null };
}
function viewHref(view: TaskView, history: boolean) {
  return '/dashboard?view=operations' + (view === 'mine' ? '' : '&role=' + view) + (history ? '&history=1' : '');
}

function OwnerPicker({ value, onChange, assignees, disabled, label, required = false }: { value: string; onChange: (value: string) => void; assignees: TaskAssignee[]; disabled: boolean; label: string; required?: boolean }) {
  return <select value={value} onChange={event => onChange(event.target.value)} aria-label={label} disabled={disabled} required={required} className="hq-kanban-select">
    <option value="">未指派</option>
    <optgroup label="工作角色">{roles.map(role => <option key={role} value={'role:' + role}>{team[role]}</option>)}</optgroup>
    <optgroup label="HQ 登入帳號">{assignees.map(user => <option key={user.id} value={'user:' + user.id}>{user.name}</option>)}</optgroup>
  </select>;
}

export function DashboardTodayTasks({ tasks, view, viewer, assignees, boards, receiving, history }: { tasks: TodayTaskRow[]; view: TaskView; viewer: TaskViewer; assignees: TaskAssignee[]; boards: string[]; receiving?: ReactNode; history: boolean }) {
  const router = useRouter();
  const selected = view === 'mine' ? viewer.role : view === 'all' ? null : view;
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('medium');
  const [owner, setOwner] = useState(view === 'mine' ? 'user:' + viewer.id : selected ? 'role:' + selected : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropStage, setDropStage] = useState<KanbanStage | null>(null);
  const [confirmedStages, setConfirmedStages] = useState<ConfirmedKanbanStages>({});
  // A refresh can stream the old card even after the CAS succeeded; reconcile by
  // persisted revision, then discard the acknowledgement once the server catches up.
  useEffect(() => {
    setConfirmedStages(current => pruneConfirmedKanbanStages(tasks, current));
  }, [tasks, confirmedStages]);
  const displayedTasks = tasks.map(task => reconcileConfirmedKanbanStage(task, confirmedStages[task.id]));
  const scope = displayedTasks.filter(task => inTaskView(task, view, viewer));
  const open = scope.filter(task => task.status !== 'done');
  const teamBoard = boards[0] ?? 'https://trello.com/b/d4yjQn4T';
  const salesBoard = boards[1] ?? 'https://trello.com/b/KNn76j6Z';

  async function run(action: () => Promise<void>, success: string) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await action();
      setNotice(success);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法更新任務，請稍後再試');
    } finally { setBusy(false); }
  }
  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!title.trim()) return;
    const target = parseOwner(owner);
    const recipient = target.role ? team[target.role] : assignees.find(user => user.id === target.assigneeId)?.name ?? '共用看板';
    await run(async () => {
      await createTodayTask(title, target.assigneeId ?? undefined, target.role, { description, dueDate, priority });
      setTitle(''); setDescription(''); setDueDate(''); setPriority('medium'); setAdding(false);
    }, '已發布給 ' + recipient + '（HQ）');
  }
  function move(task: TodayTaskRow, next: KanbanStage) {
    if (!isKanbanStage(task.status) || next === task.status) return;
    const previous = task.status;
    void run(() => confirmKanbanStage(
      () => moveKanbanTask(task.id, previous, next),
      confirmed => setConfirmedStages(current => ({ ...current, [confirmed.id]: confirmed })),
    ), '已更新「' + task.title + '」的工作階段');
  }

  return <section aria-label="角色任務看板" className="hq-workspace">
    <div className="hq-work-heading">
      <div>
        {view === 'mine' && !viewer.role ? <h2 className="hq-role-title">{viewer.name} 的工作</h2> : <TeamRoleTitle selected={selected} />}
        <div className="hq-work-stats">
          <span>待處理 <b>{open.length}</b></span>
          <span className={open.some(task => task.overdue) ? 'hq-overdue' : undefined}>逾期 <b>{open.filter(task => task.overdue).length}</b></span>
          <span>已完成 <b>{scope.length - open.length}</b></span>
        </div>
      </div>
      <button type="button" className="hq-dashboard-primary" aria-expanded={adding} aria-controls="hq-publish-task" onClick={() => setAdding(value => !value)}><Plus size={18} aria-hidden /> 發布任務</button>
    </div>

    <nav aria-label="任務看板視角" className="hq-kanban-filters">
      {(['mine', 'all', ...roles] as TaskView[]).map(key => {
        const label = key === 'mine' ? '我的工作' : key === 'all' ? '全公司' : team[key];
        const count = displayedTasks.filter(task => task.status !== 'done' && inTaskView(task, key, viewer)).length;
        return <Link key={key} href={viewHref(key, history)} prefetch={false} aria-current={view === key ? 'page' : undefined} className="hq-role-tab">{label}<span className="hq-role-count">{count}</span></Link>;
      })}
    </nav>
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className="text-muted-foreground">{history ? '全部工作紀錄' : '所有未完成工作與今日完成'}</span>
      <Link prefetch={false} href={viewHref(view, !history)} className="hq-work-board-link">{history ? '回今日工作' : '查看歷史任務'}</Link>
    </div>
    {adding && <section id="hq-publish-task" className="hq-dashboard-panel hq-kanban-compose">
      <h3>發布 HQ 任務</h3>
      <form onSubmit={publish} className="hq-kanban-form">
        <label className="hq-kanban-wide">任務名稱<input required maxLength={200} disabled={busy} value={title} onChange={e => setTitle(e.target.value)} placeholder="例如：確認本週商品拍攝清單" /></label>
        <label>指派給<OwnerPicker value={owner} onChange={setOwner} disabled={busy} assignees={assignees} label="發布任務的負責人" /></label>
        <label>截止日（預設今天）<input type="date" disabled={busy} value={dueDate} onChange={e => setDueDate(e.target.value)} /></label>
        <label>優先順序<select disabled={busy} value={priority} onChange={e => setPriority(e.target.value)}><option value="medium">一般</option><option value="high">高</option><option value="urgent">緊急</option><option value="low">低</option></select></label>
        <label className="hq-kanban-wide">工作說明<textarea rows={3} maxLength={4000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)} placeholder="交付內容、完成標準或交接資訊" /></label>
        <div className="hq-kanban-wide flex justify-end gap-2"><button type="button" className="hq-outline-action" disabled={busy} onClick={() => setAdding(false)}>取消</button><button type="submit" className="hq-dashboard-primary" disabled={busy || !title.trim()}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}發布</button></div>
      </form>
    </section>}
    {error && <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="rounded-lg border bg-card p-3 text-sm">{notice}</p>}
    <div className="hq-kanban-board">
      {kanbanStages.map(stage => {
        const list = scope.filter(task => task.status === stage.key);
        return <section key={stage.key} id={'column-' + stage.key} aria-label={stage.label + '任務'} className={'hq-kanban-column' + (dropStage === stage.key && dragging ? ' hq-kanban-drop' : '')} data-stage={stage.key}
          onDragOver={event => { if (!busy && dragging) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropStage(stage.key); } }}
          onDrop={event => { event.preventDefault(); const task = scope.find(item => item.id === dragging); setDragging(null); setDropStage(null); if (task) move(task, stage.key); }}>
          <header><span className="hq-stage-dot" aria-hidden /><h3>{stage.label}</h3><span className="hq-stage-count">{list.length}</span></header>
          <div className="hq-kanban-cards">
            {!list.length && <p className="hq-kanban-empty">目前沒有任務</p>}
            {list.map(task => {
              const role = referenceRole(task.reference);
              const name = task.assignee?.name ?? (role ? team[role] : '未指派');
              return <article key={task.id} className="hq-kanban-card" draggable={!busy}
                onDragStart={event => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; setDragging(task.id); }}
                onDragEnd={() => { setDragging(null); setDropStage(null); }}>
                <div className="hq-card-top"><span className="text-xs text-muted-foreground">{task.taskId}</span><GripVertical size={17} className="text-muted-foreground" aria-hidden /></div>
                <h4>{task.title}</h4>
                {task.description && <details className="hq-card-description"><summary><ChevronDown size={14} aria-hidden /> 工作說明</summary><p>{task.description}</p></details>}
                <div className="hq-card-meta">
                  {task.priority && <StatusBadge kind="taskPriority" value={task.priority} />}
                  {task.type && <span>{taskTypeLabel[task.type] ?? task.type}</span>}
                  <span className={task.overdue ? 'hq-overdue' : undefined}><CalendarClock size={13} aria-hidden />{task.overdue ? '逾期 ' : ''}{task.dueDate ? dateFormat.format(new Date(task.dueDate)) : '無期限'}</span>
                </div>
                <div className="hq-card-owner"><span className="hq-card-avatar" aria-hidden>{name.slice(0, 1)}</span><span>{name}</span></div>
                <div className="hq-card-controls">
                  <label><span>工作階段</span><select aria-label={task.title + '的工作階段'} className="hq-kanban-select" disabled={busy} value={task.status} onChange={e => { if (isKanbanStage(e.target.value)) move(task, e.target.value); }}>{kanbanStages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
                  {task.canReassign && task.status !== 'done' && <label><span>轉交</span><OwnerPicker label={task.title + '的負責人'} value={ownerValue(task)} assignees={assignees} disabled={busy} onChange={value => void run(() => setKanbanOwner(task.id, parseOwner(value)), '已更新負責人')} /></label>}
                  {task.canReassign && <button type="button" className="hq-task-remove text-muted-foreground hover:text-destructive" aria-label={'刪除 ' + task.title} disabled={busy} onClick={() => { if (confirm('刪除「' + task.title + '」？')) void run(() => deleteTodayTask(task.id), '已刪除任務'); }}><Trash2 size={15} /></button>}
                </div>
              </article>;
            })}
          </div>
        </section>;
      })}
    </div>
    {receiving}
    <details className="hq-dashboard-panel">
      <summary className="cursor-pointer font-semibold">角色工作入口與 Trello</summary>
      <div className="hq-kanban-links pt-3">
        <TeamWorkLinks selected={selected} />
        <section className="hq-dashboard-panel hq-trello-panel"><h3>Trello 原看板</h3>
          <a href={teamBoard} target="_blank" rel="noopener noreferrer" className="hq-outline-action">團隊看板 ↗</a>
          {(!selected || selected === 'cc' || selected === 'ming') && <a href={salesBoard} rel="noopener noreferrer" target="_blank" className="hq-outline-action">店家開發 ↗</a>}
          <p className="text-xs text-muted-foreground">此處發布及移動的是 HQ 任務；尚未與 Trello 卡片雙向同步。</p>
        </section>
      </div>
    </details>
  </section>;
}
