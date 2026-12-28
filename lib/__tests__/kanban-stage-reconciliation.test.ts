import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmKanbanStage, reconcileConfirmedKanbanStage, pruneConfirmedKanbanStages, type ConfirmedKanbanStage } from '../team-work.ts';

const row = { id: 'card', status: 'todo', completedAt: null, updatedAt: '2026-12-24T10:00:00.000Z', title: 'CC task' };
const confirmed: ConfirmedKanbanStage = { id: 'card', status: 'in_progress', completedAt: null, updatedAt: '2026-12-24T10:00:01.000Z' };

test('only a successful server acknowledgement updates the card; pending and rejected moves never do', async () => {
  const accepted: ConfirmedKanbanStage[] = [];
  let resolve!: (value: ConfirmedKanbanStage) => void;
  const pending = new Promise<ConfirmedKanbanStage>(r => { resolve = r; });
  const action = confirmKanbanStage(() => pending, value => accepted.push(value));
  assert.equal(accepted.length, 0);
  resolve(confirmed);
  await action;
  assert.deepEqual(accepted, [confirmed]);
  await assert.rejects(confirmKanbanStage(async () => { throw new Error('CAS conflict'); }, value => accepted.push(value)), /CAS conflict/);
  await confirmKanbanStage(async () => null, value => accepted.push(value));
  assert.deepEqual(accepted, [confirmed]);
});

test('confirmed stage immediately moves a stale server card and changes its column count without altering other fields', () => {
  const next = reconcileConfirmedKanbanStage(row, confirmed);
  assert.deepEqual(next, { ...row, ...confirmed });
  assert.equal(row.status, 'todo');
  const unrelated = { ...row, id: 'other' };
  const rendered = [next, reconcileConfirmedKanbanStage(unrelated, confirmed)];
  assert.equal(rendered.filter(task => task.status === 'todo').length, 1);
  assert.equal(rendered.filter(task => task.status === 'in_progress').length, 1);
  assert.deepEqual(pruneConfirmedKanbanStages([row, unrelated], { card: confirmed }), { card: confirmed });
});

test('equal or newer server versions are authoritative, including a different stage from another actor', () => {
  const acknowledged = { ...row, ...confirmed };
  const newer = { ...row, status: 'blocked', updatedAt: '2026-12-24T10:00:02.000Z' };
  const tied = { ...acknowledged, status: 'done' };
  assert.strictEqual(reconcileConfirmedKanbanStage(acknowledged, confirmed), acknowledged);
  assert.strictEqual(reconcileConfirmedKanbanStage(newer, confirmed), newer);
  assert.strictEqual(reconcileConfirmedKanbanStage(tied, confirmed), tied);
  assert.deepEqual(pruneConfirmedKanbanStages([newer], { card: confirmed }), {});
  assert.deepEqual(pruneConfirmedKanbanStages([], { card: confirmed }), {});
});

test('missing or invalid server version does not hide an authoritative row; a completed acknowledgement contains its timestamp', () => {
  const noVersion = { ...row, updatedAt: undefined };
  assert.strictEqual(reconcileConfirmedKanbanStage(noVersion, confirmed), noVersion);
  const invalid = { ...row, updatedAt: 'invalid' };
  assert.strictEqual(reconcileConfirmedKanbanStage(invalid, confirmed), invalid);
  const completed: ConfirmedKanbanStage = { ...confirmed, status: 'done', completedAt: confirmed.updatedAt };
  assert.equal(reconcileConfirmedKanbanStage(row, completed).completedAt, confirmed.updatedAt);
});
