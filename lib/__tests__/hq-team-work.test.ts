import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inScope, isRole, referenceRole, roleReference, roles, taskRole, todayTaskWhere } from '../team-work';
import { boardLinks, workDirectory } from '../work-directory';

test('全公司保留未指派工作，個人只看自己的任務', () => {
  const tasks = [
    { assignee: null, reference: roleReference('cc') },
    { assignee: { name: ' CC ' } },
    { assignee: null, reference: roleReference('jia-jun') },
    { assignee: { name: '佳君' } },
    { assignee: null },
    { assignee: { name: '其他人' } },
  ];
  assert.deepEqual(tasks.filter(t => inScope(t, null)), tasks);
  assert.deepEqual(tasks.filter(t => inScope(t, 'cc')), tasks.slice(0, 2));
  assert.deepEqual(tasks.filter(t => inScope(t, 'jia-jun')), tasks.slice(2, 4));
  assert.equal(roles.length, 4);
  for (const role of roles) assert.equal(referenceRole(roleReference(role)), role);
});

test('不把一般單號當分工，既有指派優先，不接受任意角色', () => {
  assert.equal(referenceRole('SHIP-CC'), null);
  assert.equal(roleReference(null), null);
  assert.equal(taskRole({ assignee: { name: 'Ming' }, reference: roleReference('cc') }), 'ming');
  for (const value of ['constructor', 'toString', 'hq:role:ming', 'cc ', ['cc']]) {
    assert.equal(isRole(value), false);
    assert.throws(() => roleReference(value as never));
  }
});

test('逾期未完成與當日補完的任務延續顯示', () => {
  const start = new Date('2026-12-15T00:00:00+08:00');
  const end = new Date('2026-12-15T23:59:59.999+08:00');
  const { OR } = todayTaskWhere(start, end);
  assert.ok(OR.some(c => c.dueDate?.lt === start && typeof c.status === 'object' && c.status?.in.includes('blocked') && !c.status.in.includes('done')));
  assert.ok(OR.some(c => c.status === 'done' && c.completedAt?.gte === start && c.completedAt?.lte === end));
});

test('入口區分通路、換罐與官網，Trello 僅允許一般看板連結', () => {
  assert.deepEqual(boardLinks('https://x.example,abcdefgh'), []);
  assert.deepEqual(boardLinks('A1234567,../abcde'), []);
  const boards = boardLinks('A1234567,a7654321');
  const groups = workDirectory(boards);
  const links = groups.flatMap(group => group.items);
  assert.equal(links.length, new Set(links.map(item => item[1])).size);
  assert.ok(groups.find(g => g.id === 'stores')?.items.some(item => item[1] === '/merchants'));
  assert.ok(groups.find(g => g.id === 'refill')?.items.some(item => item[1] === '/jar-exchange/stores'));
  for (const url of ['/inventory/supply', '/inventory/supply?tab=orders']) {
    assert.ok(groups.find(g => g.id === 'sales')?.items.some(item => item[1] === url && item[2] === 'HQ'));
  }
  assert.ok(links.some(([, href, target]) => href.endsWith('/content/articles') && target === 'Shopify'));
  assert.ok(links.some(([, href, target]) => href.endsWith('/customers') && target === 'Shopify'));
  assert.deepEqual(links.filter(item => item[2] === 'Trello').map(item => item[1]), ['https://trello.com/b/A1234567', 'https://trello.com/b/a7654321']);
});
