import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleDashboardActions, type DashboardAction } from '../dashboard-action-visibility';

const row = (title: string, count: number | undefined): DashboardAction => ['今日', title, count, '筆', '/dashboard'];

test('所有已知待辦為零時隱藏整個區塊', () => {
  assert.deepEqual(visibleDashboardActions([row('待出貨', 0)], [row('盤點', 0)], false), { primary: [], extra: [], showPanel: false });
});
test('混合待辦時只保留有事件的項目', () => {
  const active = row('待出貨', 3);
  assert.deepEqual(visibleDashboardActions([row('待審核', 0), active], [row('盤點', 0)], false), { primary: [active], extra: [], showPanel: true });
});
test('額外提醒有事件時仍顯示，不遺漏庫存或盤點工作', () => {
  const extra = row('需盤點', 2);
  assert.deepEqual(visibleDashboardActions([row('待出貨', 0)], [extra], false), { primary: [], extra: [extra], showPanel: true });
});
test('讀取失敗或數量未知時保留提醒，不冒充零事件', () => {
  const unknown = row('待審核', undefined);
  assert.deepEqual(visibleDashboardActions([unknown], [], false), { primary: [unknown], extra: [], showPanel: true });
  assert.equal(visibleDashboardActions([row('待出貨', 0)], [], true).showPanel, true);
});
