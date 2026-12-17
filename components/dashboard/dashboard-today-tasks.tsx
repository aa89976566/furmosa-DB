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
import { TeamShortcuts } from './friendly-role-dashboard';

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

  return (
    <>
    <TeamShortcuts selected={selected} tasks={items} />
    {receiving}
    {boards.length === 2 && <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <span className="font-semibold">Trello</span>
      <a href={boards[0]} rel="noopener noreferrer" target="_blank" className="underline underline-offset-4">團隊看板 ↗</a>
      {(!selected || selected === 'cc' || selected === 'ming') && <a href={boards[1]} rel="noopener noreferrer" target="_blank" className="underline underline-offset-4">店家開發 ↗</a>}
      <span className="text-xs text-muted-foreground">卡片在 Trello 管理</span>
    </div>}
    <div className="flex flex-col rounded-2xl border border-border/70 bg-surface-raised p-4 shadow-card">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold">
            <ListTodo className="h-4 w-4 text-primary" />
            {selected ? team[selected] + ' 的看板任務' : '全公司進度'}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            待辦 {active.length}　<span className="text-destructive">逾期 {active.filter(t => t.overdue).length}</span>　已完成 {done.length}
            {!selected && <>　未指派 {active.filter(t => !t.assignee && !taskRole(t)).length}</>}
          </p>
        </div>
        <Link
          href="/tasks"
          title="開啟完整任務看板（待辦、進行中、已完成等）"
          className="relative z-20 inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-background px-3 text-xs font-medium text-foreground shadow-sm transition-colors hover:border-primary/40 hover:bg-muted/60"
        >
          任務看板
        </Link>
      </div>

      <form onSubmit={handleAdd} className="mb-2 flex gap-2">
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

      <ul className="max-h-[28rem] space-y-1 overflow-y-auto">
        {active.length === 0 && done.length === 0 ? (
          <li className="py-6 text-center text-sm text-muted-foreground">
            {selected ? '目前沒有指派給 ' + team[selected] + ' 的看板任務。' : '尚無任務，上方輸入後按 + 或 Enter 新增'}
          </li>
        ) : null}
        {active.map((task) => (
          <TaskRow
            key={task.id}
            task={task}
            onToggle={onToggle}
            onAssign={onAssign}
            onRemove={onRemove}
            disabled={saving}
          />
        ))}
        {done.length > 0 ? (
          <li className="pt-2">
            <div className="mb-1 flex items-center justify-between gap-2 px-1">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                已完成
              </p>
              <Link
                href="/tasks#column-done"
                className="text-[10px] text-info hover:underline"
              >
                在看板查看 →
              </Link>
            </div>
            <ul className="space-y-1">
              {done.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  onToggle={onToggle}
                  onAssign={onAssign}
                  onRemove={onRemove}
                  disabled={saving}
                />
              ))}
            </ul>
          </li>
        ) : null}
      </ul>
    </div>
    </>
  );
}

function OwnerSelect({ label, value, disabled, onChange }: {
  label: string;
  value: RoleKey | null;
  disabled: boolean;
  onChange: (role: RoleKey | null) => void;
}) {
  return <select aria-label={label} disabled={disabled} value={value ?? ''}
    className="min-h-10 rounded-lg border bg-card px-2 text-sm"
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
        'group flex items-start gap-2 rounded-lg border border-transparent px-1 py-1.5 hover:border-border/60 hover:bg-muted/30',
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
          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition-colors',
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
