import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const source = readFileSync(new URL('../../../components/dashboard/dashboard-today-tasks.tsx', import.meta.url), 'utf8');
const history = readFileSync(new URL('../../../app/(main)/tasks/page.tsx', import.meta.url), 'utf8');
const actions = readFileSync(new URL('../../../app/(main)/dashboard/task-actions.ts', import.meta.url), 'utf8');

test('完整歷史看板與今日工作共享同一個互動元件', () => {
  assert.match(history, /redirect\('\/dashboard\?view=operations&role=all&history=1'\)/);
  assert.match(source, /kanbanStages\.map/);
  assert.match(source, /onDrop=/);
  assert.match(source, /moveKanbanTask\(task\.id, previous, next\)/);
  assert.match(actions, /where: \{ id, status: previous \}/);
});
test('卡片仍提供優先級、類型、負責人、期限及完整說明', () => {
  assert.match(source, /StatusBadge kind="taskPriority"/);
  assert.match(source, /taskTypeLabel\[task\.type\]/);
  assert.match(source, /task\.assignee\?\.name/);
  assert.match(source, /task\.dueDate/);
  assert.match(source, /逾期/);
  assert.match(source, /task\.description/);
});
test('發布和轉交對應真正的 HQ 任務操作', () => {
  assert.match(source, /createTodayTask\(title, target\.assigneeId/);
  assert.match(source, /setKanbanOwner\(task\.id, parseOwner\(value\)\)/);
  assert.match(actions, /reference: roleReference\(owner\.role\)/);
});
