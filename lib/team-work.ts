export const team = {
  ming: 'Ming',
  cc: 'CC',
  'jia-jun': '佳君',
  'jie-xin': '潔心',
} as const;
export type RoleKey = keyof typeof team;
export const roles = Object.keys(team) as RoleKey[];

export function isRole(value: unknown): value is RoleKey {
  return typeof value === 'string' && Object.hasOwn(team, value);
}

// General tasks can refer to a team role without creating a login.
// Never repurpose a booking, order or shipment reference for this.
export function roleReference(role: RoleKey | null) {
  if (role === null) return null;
  if (!isRole(role)) throw new Error('請選擇有效的工作分工');
  return 'hq:role:' + role;
}

export function referenceRole(reference?: string | null) {
  return roles.find(role => roleReference(role) === reference) ?? null;
}

type Owner = { assignee: { name: string; id?: string } | null; reference?: string | null };

export type TaskViewer = { id: string; name: string; role: RoleKey | null };
export type TaskView = 'mine' | 'all' | RoleKey;
export function roleForName(name: string): RoleKey | null {
  const normalized = name.trim().toLowerCase();
  return roles.find(role => team[role].toLowerCase() === normalized) ?? null;
}
export function resolveTaskView(value: unknown): TaskView {
  return value === 'all' || isRole(value) ? value : 'mine';
}
export function inTaskView(task: Owner, view: TaskView, viewer: TaskViewer): boolean {
  if (view === 'all') return true;
  if (view !== 'mine') return taskRole(task) === view;
  return task.assignee ? task.assignee.id === viewer.id : viewer.role !== null && referenceRole(task.reference) === viewer.role;
}

export const kanbanStages = [
  { key: 'todo', label: '待處理' },
  { key: 'in_progress', label: '進行中' },
  { key: 'blocked', label: '待協助' },
  { key: 'done', label: '已完成' },
] as const;
export type KanbanStage = typeof kanbanStages[number]['key'];
export function isKanbanStage(value: unknown): value is KanbanStage {
  return kanbanStages.some(stage => stage.key === value);
}
export function kanbanTaskWhere(start: Date, end: Date, history = false) {
  return history ? {} : { OR: [
    { status: { in: ['todo', 'in_progress', 'blocked'] } },
    { status: 'done', completedAt: { gte: start, lte: end } },
  ] };
}
export function taskRole(task: Owner) {
  if (!task.assignee) return referenceRole(task.reference);
  return roleForName(task.assignee.name);
}

export function inScope(task: Owner, selected: RoleKey | null) {
  return selected === null || taskRole(task) === selected;
}

export function todayTaskWhere(start: Date, end: Date) {
  return { OR: [
    { dueDate: { gte: start, lte: end } },
    { createdAt: { gte: start, lte: end } },
    { status: { in: ['todo', 'in_progress', 'blocked'] }, dueDate: { lt: start } },
    { status: 'done', completedAt: { gte: start, lte: end } },
  ] };
}
