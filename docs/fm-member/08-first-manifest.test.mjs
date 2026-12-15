import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateMemberReleaseGate } from './08-release-gate.mjs';
import { firstMemberReleaseManifest as manifest } from './08-first-manifest.mjs';

test('first manifest remains blocked by named unverified real integrations', () => {
  const result = evaluateMemberReleaseGate(manifest);
  assert.equal(result.decision, 'blocked');
  assert.equal(result.productionAllowed, false);
  assert.deepEqual(result.blockers, ['EVIDENCE_UNVERIFIED']);
  assert.deepEqual(result.counts,
    { passed: 8, failed: 0, unverified: 3, pendingApproval: 4 });
});

test('every required category has isolated passing evidence', () => {
  const result = evaluateMemberReleaseGate(manifest);
  assert.equal(result.categories.length, 8);
  assert.ok(result.categories.every(item => item.status !== 'missing' && item.status !== 'failed'));
});

test('real payment, cross-node atomicity and real LINE stay unverified', () => {
  const result = evaluateMemberReleaseGate(manifest);
  assert.equal(result.categories.find(x => x.category === 'orders').status, 'unverified');
  assert.equal(result.categories.find(x => x.category === 'replay').status, 'unverified');
  assert.equal(result.categories.find(x => x.category === 'mobile').status, 'unverified');
});

test('manifest is synthetic-only and records no production access', () => {
  assert.equal(manifest.syntheticOnly, true);
  assert.equal(manifest.realSubjectsUsed, false);
  assert.equal(manifest.productionWrites, false);
  assert.equal(manifest.preview.productionDatabase, false);
  assert.equal(manifest.rollback.schemaChanged, false);
  assert.equal(manifest.rollback.migrationCreated, false);
  assert.equal(manifest.rollback.productionTouched, false);
});

test('resolving real integration evidence can only reach private preview', () => {
  const candidate = structuredClone(manifest);
  for (const item of candidate.evidence) if (item.status === 'unverified') item.status = 'passed';
  const result = evaluateMemberReleaseGate(candidate);
  assert.equal(result.decision, 'private-preview-ready');
  assert.equal(result.privatePreviewReady, true);
  assert.equal(result.productionAllowed, false);
  assert.equal(result.counts.pendingApproval, 4);
});
