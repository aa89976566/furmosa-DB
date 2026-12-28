import assert from 'node:assert/strict';
import test from 'node:test';
import { personalOpenTaskWhere, personalWorkPreview } from '../team-work';

test('首頁只查本人及未指派帳號的本人角色任務', () => {
  assert.deepEqual(personalOpenTaskWhere({ id: 'user-cc', role: 'cc' }), {
    status: { in: ['todo', 'in_progress', 'blocked'] },
    OR: [{ assigneeId: 'user-cc' }, { assigneeId: null, reference: 'hq:role:cc' }],
  });
});
test('未對應角色的帳號只依本人 ID 查詢，不猜測其他角色', () => {
  assert.deepEqual(personalOpenTaskWhere({ id: 'other', role: null }), {
    status: { in: ['todo', 'in_progress', 'blocked'] }, OR: [{ assigneeId: 'other' }],
  });
});
test('無任務則沒有摘要列，逾期及高優先工作優先，最多五列', () => {
  const start = new Date('2026-12-21T00:00:00+08:00');
  assert.deepEqual(personalWorkPreview([], start), { total: 0, rows: [] });
  const task = (id: string, priority: string, dueDate: Date | null) => ({ id, priority, dueDate });
  const late = task('late', 'low', new Date('2026-12-20T23:59:59+08:00'));
  const urgent = task('urgent', 'urgent', null);
  const rows = [task('a', 'medium', null), task('b', 'medium', null), urgent, task('c', 'low', null), late, task('d', 'high', null)];
  const result = personalWorkPreview(rows, start);
  assert.equal(result.total, 6);
  assert.equal(result.rows.length, 5);
  assert.deepEqual(result.rows.slice(0, 3).map(row => row.id), ['late', 'urgent', 'd']);
  assert.equal(result.rows[0].overdue, true);
  assert.equal(result.rows[1].overdue, false);
});
