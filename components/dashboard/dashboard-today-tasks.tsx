'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  createTodayTask,
  deleteTodayTask,
  setTaskRole,
  toggleTodayTask,
} from '@/app/(main)/dashboard/task-actions';
import type { TodayTaskRow } from '@/lib/dashboard-tasks';
import { Check, ListTodo, Loader2, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';

import { inScope, isRole, roles, roleReference, taskRole, team, type RoleKey } from '@/lib/team-work';
import { TeamRoleTitle, TeamShortcuts, TeamWorkLinks } from './friendly-role-dashboard';

export function DashboardTodayTasks({ tasks, selected, boards, receiving }: { tasks: TodayTaskRow[]; selected: RoleKey | null; boards: string[]; receiving?: ReactNode }) {
  const router = useRouter();
  const [items, setItems] = useState(tasks);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setItems(tasks), [tasks]);
  const [owner, setOwner] = useState<RoleKey | null>(selected);
  const scope = items.filter(task => inScope(task, selected));
  const active = scope.filter((t) => t.status !== 'done');
  const done = scope.filter((t) => t.status === 'done');
  const required = active.filter(t => t.status !== 'blocked').sort((a, b) => Number(b.overdue) - Number(a.overdue));
  const blocked = active.filter(t => t.status === 'blocked');
  const trelloList = selected === 'cc' ? 'CC｜專案／行政'
    : selected === 'jia-jun' ? '內容與社群｜佳君'
    : selected === 'jie-xin' ? '潔心｜產品與視覺'
    : '本月目標・本週共同行動';
  // If the deployment has configured board links, prefer those. These are the
  // verified Furmosa team boards; opening them still requires Trello access.
  const teamBoard = boards[0] ?? 'https://trello.com/b/d4yjQn4T';
  const salesBoard = boards[1] ?? 'https://trello.com/b/KNn76j6Z';

  async function handleAdd(e?: React.FormEvent) {
    e?.preventDefault();
    const title = draft.trim();
    if (!title || saving) return;

    setSaving(true);
    setError(null);
    try {
      const created = await createTodayTask(title, undefined, owner);
      setItems((prev) => {
        if (prev.some((t) => t.id === created.id)) return prev;
        return [...prev, created];
      });
      setDraft('');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增失敗，請稍後再試');
    } finally {
      setSaving(false);
    }
  }

  async function onToggle(task: TodayTaskRow, checked: boolean) {
    const snapshot = items;
    setItems((prev) =>
      prev.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: checked ? 'done' : 'todo',
              completedAt: checked ? new Date().toISOString() : null,
            }
          : t,
      ),
    );
    setSaving(true);
    setError(null);
    try {
      await toggleTodayTask(task.id, checked);
      router.refresh();
    } catch (e) {
      setItems(snapshot);
      setError(e instanceof Error ? e.message : '更新失敗');
    } finally {
      setSaving(false);
    }
  }

  async function onAssign(task: TodayTaskRow, role: RoleKey | null) {
    setSaving(true);
    setError(null);
    try {
      await setTaskRole(task.id, role, taskRole(task));
      setItems(prev => prev.map(item => item.id === task.id ? { ...item, reference: roleReference(role) } : item));
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '分工更新失敗');
    } finally {
      setSaving(false);
    }
  }

  async function onRemove(task: TodayTaskRow) {
    if (!confirm(`刪除「${task.title}」？`)) return;
    const snapshot = items;
    setItems((prev) => prev.filter((t) => t.id !== task.id));
    setSaving(true);
    setError(null);
    try {
      await deleteTodayTask(task.id);
      router.refresh();
    } catch (err) {
      setItems(snapshot);
      setError(err instanceof Error ? err.message : '刪除失敗');
    } finally {
      setSaving(false);
    }
  }

  const renderRows = (rows: TodayTaskRow[]) => rows.map(task => (
    <TaskRow key={task.id} task={task} onToggle={onToggle} onAssign={onAssign} onRemove={onRemove} disabled={saving} />
  ));

  return (
    <section aria-label="今日角色工作台" className="space-y-5">
      <TeamShortcuts selected={selected} tasks={items} navigationOnly />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <TeamRoleTitle selected={selected} />
          <p className="mt-1 text-sm text-muted-foreground">HQ 待辦 {active.length}　<span className="text-destructive">逾期 {active.filter(t => t.overdue).length}</span>　已完成 {done.length}
            {!selected && <>　未指派 {active.filter(t => !t.assignee && !taskRole(t)).length}</>}
          </p>
        </div>
        <Link href="/tasks" className="inline-flex min-h-11 items-center rounded-xl border bg-card px-3 text-sm font-medium hover:bg-muted">完整任務看板 →</Link>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 space-y-4">
          <div className="rounded-2xl border bg-card p-4">
            <h3 className="mb-3 flex items-center gap-2 font-semibold"><ListTodo className="h-4 w-4" /> 新增 HQ 待辦</h3>
      <form onSubmit={handleAdd} className="flex flex-wrap gap-2">
        {!selected && <OwnerSelect label="新任務負責人" value={owner} disabled={saving} onChange={setOwner} />}
        <Input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleAdd();
            }
          }}
          aria-label="新增今日待辦" placeholder={owner ? "新增給 " + team[owner] + " 的工作" : "新增共用待辦…"}
          maxLength={200}
          disabled={saving}
          className="h-10 min-w-0 flex-1 rounded-xl text-sm"
        />
        <Button
          type="submit"
          size="sm"
          disabled={saving || !draft.trim()}
          aria-label="新增任務"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Plus className="h-4 w-4" />
          )}
        </Button>
      </form>

      {error ? (
        <p className="mb-2 rounded-md border border-destructive/30 bg-destructive/5 px-2 py-1.5 text-xs text-destructive">
          {error}
        </p>
      ) : null}

          </div>
          {receiving}
          <section aria-label="今天必做" className="rounded-2xl border bg-card p-4">
            <h3 className="mb-3 border-l-4 border-[#ffcf19] pl-2 font-bold">今天必做</h3>
            {required.length ? <ul className="divide-y">{renderRows(required)}</ul>
              : <p className="py-2 text-sm text-muted-foreground">目前沒有待辦。</p>}
          </section>
          <section aria-label="待確認" className="rounded-2xl border bg-card p-4">
            <h3 className="mb-3 border-l-4 border-[#ffcf19] pl-2 font-bold">待確認</h3>
            {blocked.length ? <ul className="divide-y">{renderRows(blocked)}</ul>
              : <p className="py-2 text-sm text-muted-foreground">目前沒有需要協助的 HQ 任務。</p>}
          </section>
          <details className="rounded-2xl border bg-card p-4">
            <summary className="cursor-pointer font-semibold">已完成（{done.length}）</summary>
            {done.length ? <ul className="mt-3 divide-y">{renderRows(done)}</ul>
              : <p className="mt-3 text-sm text-muted-foreground">今天尚無完成紀錄。</p>}
          </details>
        </div>
        <aside className="space-y-4">
          <TeamWorkLinks selected={selected} />
          <section aria-label="Trello 任務入口" className="space-y-3 rounded-2xl border bg-card p-4">
            <h3 className="font-bold">Trello 任務</h3>
            <p className="text-sm text-muted-foreground">{trelloList}</p>
            <a href={teamBoard} rel="noopener noreferrer" target="_blank" className="flex min-h-11 items-center justify-between rounded-xl border px-3 text-sm font-semibold hover:border-[#ffcf19]">開啟團隊看板 <span aria-hidden>↗</span></a>
            <p className="text-xs text-muted-foreground">團隊看板也包含本週共同行動。</p>
            {(!selected || selected === 'cc' || selected === 'ming') && <a href={salesBoard} rel="noopener noreferrer" target="_blank" className="flex min-h-11 items-center justify-between rounded-xl border px-3 text-sm font-medium hover:border-[#ffcf19]">店家開發 <span aria-hidden>↗</span></a>}
            <p className="text-xs leading-relaxed text-muted-foreground">Trello 卡片在原看板管理；此頁勾選只更新 HQ，尚未同步 Trello。</p>
          </section>
        </aside>
      </div>
    </section>
  );
}

function OwnerSelect({ label, value, disabled, onChange }: {
  label: string;
  value: RoleKey | null;
  disabled: boolean;
  onChange: (role: RoleKey | null) => void;
}) {
  return <select aria-label={label} disabled={disabled} value={value ?? ''}
    className="min-h-10 max-w-full rounded-lg border bg-card px-2 text-sm"
    onChange={event => onChange(isRole(event.target.value) ? event.target.value : null)}>
    <option value="">未指派</option>
    {roles.map(role => <option key={role} value={role}>{team[role]}</option>)}
  </select>;
}

function TaskRow({
  task,
  onToggle,
  onRemove,
  onAssign,
  disabled,
}: {
  task: TodayTaskRow;
  onToggle: (task: TodayTaskRow, done: boolean) => void;
  onAssign: (task: TodayTaskRow, role: RoleKey | null) => void;
  onRemove: (task: TodayTaskRow) => void;
  disabled: boolean;
}) {
  const isDone = task.status === 'done';
  const role = taskRole(task);

  return (
    <li
      className={cn(
        'group flex flex-wrap items-center gap-2 rounded-lg border border-transparent px-1 py-3 hover:border-border/60 hover:bg-muted/30',
        isDone && 'opacity-70',
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-label={task.title}
        aria-checked={isDone}
        disabled={disabled}
        onClick={() => void onToggle(task, !isDone)}
        className={cn(
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition-colors',
          isDone
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-input bg-background hover:border-primary/50',
        )}
      >
        {isDone ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
      </button>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            'break-words text-sm leading-snug',
            isDone && 'text-muted-foreground line-through',
          )}
        >
          {task.title}
        </p>
        <p className="text-xs text-muted-foreground">
          {!isDone && task.overdue && <strong className="mr-2 text-destructive">逾期</strong>}
          {task.status === 'blocked' ? '需要協助' : task.status === 'in_progress' ? '進行中' : task.taskId}
        </p>
      </div>
      {task.assignable && !isDone ? (
        <OwnerSelect label={task.title + ' 的負責人'} value={role} disabled={disabled} onChange={value => onAssign(task, value)} />
      ) : <span className="max-w-24 truncate text-sm">{task.assignee?.name ?? (role ? team[role] : '未指派')}</span>}
      <button
        type="button"
        onClick={() => void onRemove(task)}
        disabled={disabled}
        className="shrink-0 rounded p-1 text-muted-foreground opacity-70 transition-opacity focus-visible:opacity-100 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
        aria-label="刪除任務"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}
