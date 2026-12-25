'use server';

import { getCurrentUser } from '@/lib/auth';
import { roleReference, referenceRole, isKanbanStage, isRole, type ConfirmedKanbanStage, type KanbanStage, type RoleKey } from '@/lib/team-work';
import { prisma } from '@/lib/prisma';
import { endOfToday, type TodayTaskRow } from '@/lib/dashboard-tasks';
import { revalidatePath } from 'next/cache';
import { createHash } from 'node:crypto';

const pad = (n: number, width = 4) => String(n).padStart(width, '0');

async function nextTaskId() {
  const rows = await prisma.task.findMany({ where: { taskId: { startsWith: 'TASK-' } }, select: { taskId: true } });
  let max = 0;
  for (const { taskId } of rows) {
    const m = taskId.match(/^TASK-(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `TASK-${pad(max + 1)}`;
}

function refreshTasks() {
  revalidatePath('/dashboard');
  revalidatePath('/tasks');
}

export async function createTodayTask(title: string, assigneeId?: string, role: RoleKey | null = null, details?: { description?: string; dueDate?: string; priority?: string }): Promise<TodayTaskRow> {
  if (!await getCurrentUser()) throw new Error('請重新登入 HQ');
  if (role && assigneeId) throw new Error('請只選一位負責人');
  const trimmed = title.trim();
  if (!trimmed || trimmed.length > 200) throw new Error('請輸入 1 至 200 字的工作名稱');
  if (assigneeId && !await prisma.user.findUnique({ where: { id: assigneeId }, select: { id: true } })) throw new Error('找不到這位協作者');
  const description = details?.description?.trim() || null;
  if (description && description.length > 4000) throw new Error('說明不得超過 4000 字');
  const priority = details?.priority ?? 'medium';
  if (!['low', 'medium', 'high', 'urgent'].includes(priority)) throw new Error('請選擇有效優先順序');
  const due = details?.dueDate;
  if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)) || new Date(due).toISOString().slice(0, 10) !== due)) throw new Error('請輸入有效日期');
  const dueDate = due ? new Date(due + 'T23:59:59.999+08:00') : endOfToday();
  const created = await prisma.task.create({
    data: {
      taskId: await nextTaskId(),
      title: trimmed,
      type: 'general',
      status: 'todo',
      priority,
      dueDate,
      description,
      reference: roleReference(role),
      assigneeId: assigneeId || undefined,
    },
    include: { assignee: { select: { id: true, name: true } } },
  });
  refreshTasks();
  return {
    id: created.id,
    taskId: created.taskId,
    reference: created.reference,
    assignable: !created.assignee,
    overdue: created.dueDate ? created.dueDate < new Date() : false,
    dueDate: created.dueDate?.toISOString() ?? null,
    priority: created.priority,
    description: created.description,
    type: created.type,
    canReassign: true,
    title: created.title,
    status: created.status,
    completedAt: created.completedAt ? created.completedAt.toISOString() : null,
    assignee: created.assignee,
  };
}

export async function setTaskRole(id: string, role: RoleKey | null, previous: RoleKey | null) {
  if (!await getCurrentUser()) throw new Error('請重新登入 HQ');
  if (typeof id !== 'string' || !id.trim()) throw new Error('找不到任務');
  const result = await prisma.task.updateMany({
    where: { id, type: 'general', status: { not: 'done' }, assigneeId: null, reference: roleReference(previous) },
    data: { reference: roleReference(role) },
  });
  if (result.count !== 1) throw new Error('分工已變更，請重新整理後再試');
  refreshTasks();
}

/** Kanban moves use the persisted stage, not a local-only checkbox. */
export async function moveKanbanTask(id: string, previous: KanbanStage, next: KanbanStage): Promise<ConfirmedKanbanStage | null> {
  if (!await getCurrentUser()) throw new Error('請重新登入 HQ');
  if (!id || !isKanbanStage(previous) || !isKanbanStage(next)) throw new Error('任務階段無效');
  if (previous === next) return null;
  const updatedAt = new Date();
  const completedAt = next === 'done' ? updatedAt : null;
  const result = await prisma.task.updateMany({
    where: { id, status: previous },
    data: { status: next, completedAt, updatedAt },
  });
  if (result.count !== 1) throw new Error('任務階段已變更，請重新整理後再試');
  refreshTasks();
  return { id, status: next, completedAt: completedAt?.toISOString() ?? null, updatedAt: updatedAt.toISOString() };
}

/** Only manually managed general tasks can be reassigned here; keep order/shipment references intact. */
export async function setKanbanOwner(id: string, owner: { role: RoleKey | null; assigneeId: string | null }) {
  if (!await getCurrentUser()) throw new Error('請重新登入 HQ');
  if (owner.role !== null && (!isRole(owner.role) || owner.assigneeId)) throw new Error('請選擇單一有效負責人');
  if (owner.assigneeId && !await prisma.user.findUnique({ where: { id: owner.assigneeId }, select: { id: true } })) throw new Error('找不到這位協作者');
  const task = await prisma.task.findUnique({ where: { id }, select: { reference: true, type: true, assigneeId: true, status: true } });
  if (!task || task.type !== 'general' || task.status === 'done' || (task.reference !== null && !referenceRole(task.reference))) throw new Error('這筆任務需從原工作流程變更負責人');
  const result = await prisma.task.updateMany({
    where: { id, type: 'general', reference: task.reference, assigneeId: task.assigneeId, status: task.status },
    data: { reference: roleReference(owner.role), assigneeId: owner.assigneeId || null },
  });
  if (result.count !== 1) throw new Error('任務已變更，請重新整理後再試');
  refreshTasks();
}

export async function toggleTodayTask(taskId: string, done: boolean) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { id: true } });
  if (!task) throw new Error('工作不存在');
  await prisma.task.update({
    where: { id: taskId },
    data: done ? { status: 'done', completedAt: new Date() } : { status: 'todo', completedAt: null },
  });
  refreshTasks();
}

export async function assignTodayTask(taskId: string, assigneeId: string | null) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { id: true, reference: true } });
  if (!task) throw new Error('工作不存在');
  if (assigneeId) {
    const user = await prisma.user.findUnique({ where: { id: assigneeId }, select: { id: true } });
    if (!user) throw new Error('找不到這位協作者');
  }
  await prisma.task.update({
    where: { id: taskId, reference: task.reference },
    data: { assigneeId: assigneeId || null, ...(referenceRole(task.reference) ? { reference: null } : {}) },
  });
  refreshTasks();
}

export async function deleteTodayTask(taskId: string) {
  if (!await getCurrentUser()) throw new Error('請重新登入 HQ');
  await prisma.task.delete({ where: { id: taskId } });
  refreshTasks();
}


export type TaskAttachmentView = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  dataUrl: string;
};

export type TaskDetails = {
  id: string;
  title: string;
  description: string | null;
  assignee: { id: string; name: string } | null;
  attachments: TaskAttachmentView[];
};

export async function getTaskDetails(taskId: string): Promise<TaskDetails> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      title: true,
      description: true,
      assignee: { select: { id: true, name: true } },
      attachments: {
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true, data: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  if (!task) throw new Error('工作不存在');
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    assignee: task.assignee,
    attachments: task.attachments.map((attachment) => ({
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      createdAt: attachment.createdAt.toISOString(),
      dataUrl: `data:${attachment.mimeType};base64,${Buffer.from(attachment.data).toString('base64')}`,
    })),
  };
}

export async function updateTaskDescription(taskId: string, description: string) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { id: true } });
  if (!task) throw new Error('工作不存在');
  await prisma.task.update({ where: { id: taskId }, data: { description: description.trim() || null } });
  refreshTasks();
}

export async function addTaskAttachment(taskId: string, formData: FormData) {
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: { id: true } });
  if (!task) throw new Error('工作不存在');
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) throw new Error('請選擇圖片');
  if (!file.type.startsWith('image/')) throw new Error('目前只支援圖片');
  if (file.size > 50 * 1024 * 1024) throw new Error('圖片不能超過 50 MB');
  const data = Buffer.from(await file.arrayBuffer());
  await prisma.taskAttachment.create({
    data: {
      taskId,
      fileName: file.name.slice(0, 180),
      mimeType: file.type,
      sizeBytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      data,
    },
  });
  refreshTasks();
}
