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

type Owner = { assignee: { name: string } | null; reference?: string | null };
export function taskRole(task: Owner) {
  if (!task.assignee) return referenceRole(task.reference);
  const name = task.assignee.name.trim().toLowerCase();
  return roles.find(role => team[role].toLowerCase() === name) ?? null;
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
