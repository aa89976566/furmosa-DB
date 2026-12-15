import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateMemberReleaseGate } from './08-release-gate.mjs';

const commit = 'a'.repeat(40);
function manifest() {
  return {
    schemaVersion: 1,
    phase: 'private-preview',
    commit,
    syntheticOnly: true,
    realSubjectsUsed: false,
    productionWrites: false,
    preview: { state: 'READY', target: 'preview', productionDatabase: false },
    suites: [
      { name: 'member', commit, passed: 474, failed: 0, skipped: 0 },
      { name: 'cross-channel', commit: 'b'.repeat(40), passed: 30, failed: 0, skipped: 0 },
    ],
    evidence: [
      { id: 'unverified-denied', category: 'identity', status: 'passed' },
      { id: 'old-account-denied', category: 'ownership', status: 'passed' },
      { id: 'late-order-stale', category: 'orders', status: 'passed' },
      { id: 'partial-full-over-refund', category: 'refunds', status: 'passed' },
      { id: 'duplicate-conflict', category: 'replay', status: 'passed' },
      { id: 'outage-fresh-retry', category: 'recovery', status: 'passed' },
      { id: 'small-wide-layout', category: 'mobile', status: 'passed' },
      { id: 'three-files-only', category: 'rollback', status: 'passed' },
    ],
    approvals: [
      { id: 'refund-points-policy', status: 'pending_approval' },
      { id: 'welcome-voucher-policy', status: 'pending_approval' },
    ],
    rollback: {
      schemaChanged: false,
      migrationCreated: false,
      productionTouched: false,
      paths: ['docs/fm-member/08-release-gate.mjs'],
    },
  };
}

test('all technical evidence may pass private preview while approvals remain pending', () => {
  const result = evaluateMemberReleaseGate(manifest());
  assert.equal(result.decision, 'private-preview-ready');
  assert.equal(result.privatePreviewReady, true);
  assert.equal(result.productionAllowed, false);
  assert.deepEqual(result.counts, { passed: 8, failed: 0, unverified: 0, pendingApproval: 2 });
});

for (const [label, change, blocker] of [
  ['real subject', x => { x.realSubjectsUsed = true; }, 'MANIFEST_INVALID'],
  ['production write', x => { x.productionWrites = true; }, 'MANIFEST_INVALID'],
  ['production database', x => { x.preview.productionDatabase = true; }, 'MANIFEST_INVALID'],
  ['non-ready preview', x => { x.preview.state = 'ERROR'; }, 'MANIFEST_INVALID'],
  ['test failure', x => { x.suites[0].failed = 1; }, 'TEST_FAILURE'],
  ['skipped test', x => { x.suites[0].skipped = 1; }, 'TEST_SKIPPED'],
  ['schema change', x => { x.rollback.schemaChanged = true; }, 'ROLLBACK_INCOMPLETE'],
  ['migration', x => { x.rollback.migrationCreated = true; }, 'ROLLBACK_INCOMPLETE'],
  ['production touched', x => { x.rollback.productionTouched = true; }, 'ROLLBACK_INCOMPLETE'],
  ['missing rollback path', x => { x.rollback.paths = []; }, 'ROLLBACK_INCOMPLETE'],
]) test(label + ' blocks release', () => {
  const value = manifest(); change(value);
  const result = evaluateMemberReleaseGate(value);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.blockers.includes(blocker));
});

test('a failed identity scenario is reported separately from missing evidence', () => {
  const value = manifest(); value.evidence[0].status = 'failed';
  const result = evaluateMemberReleaseGate(value);
  assert.ok(result.blockers.includes('EVIDENCE_FAILED'));
  assert.equal(result.categories.find(item => item.category === 'identity').status, 'failed');
  assert.equal(result.counts.failed, 1);
});

test('an unverified mobile check cannot be described as passed', () => {
  const value = manifest(); value.evidence.find(item => item.category === 'mobile').status = 'unverified';
  const result = evaluateMemberReleaseGate(value);
  assert.ok(result.blockers.includes('EVIDENCE_UNVERIFIED'));
  assert.equal(result.categories.find(item => item.category === 'mobile').status, 'unverified');
});

test('a missing category blocks the gate', () => {
  const value = manifest(); value.evidence = value.evidence.filter(item => item.category !== 'refunds');
  const result = evaluateMemberReleaseGate(value);
  assert.ok(result.blockers.includes('CATEGORY_MISSING'));
  assert.equal(result.categories.find(item => item.category === 'refunds').status, 'missing');
});

test('duplicate evidence IDs are rejected', () => {
  const value = manifest(); value.evidence[1].id = value.evidence[0].id;
  assert.ok(evaluateMemberReleaseGate(value).blockers.includes('EVIDENCE_DUPLICATE'));
});

test('malformed suite, evidence and approval records are rejected', () => {
  for (const change of [
    x => { x.suites[0].commit = 'short'; },
    x => { x.evidence[0].category = 'unknown'; },
    x => { x.approvals[0].status = 'guessed'; },
  ]) {
    const value = manifest(); change(value);
    assert.ok(evaluateMemberReleaseGate(value).blockers.includes('MANIFEST_INVALID'));
  }
});

test('public decision never exposes commits, suite names, evidence IDs or rollback paths', () => {
  const raw = JSON.stringify(evaluateMemberReleaseGate(manifest()));
  for (const secret of [commit, 'member', 'cross-channel', 'unverified-denied',
    'docs/fm-member/08-release-gate.mjs']) assert.doesNotMatch(raw, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('invalid input fails closed without throwing', () => {
  for (const input of [null, [], {}, { schemaVersion: 1 }]) {
    const result = evaluateMemberReleaseGate(input);
    assert.equal(result.decision, 'blocked');
    assert.ok(result.blockers.includes('MANIFEST_INVALID'));
  }
});


test('duplicate approval IDs are rejected so one decision cannot be counted twice', () => {
  const value = manifest();
  value.approvals.push({ ...value.approvals[0] });
  const result = evaluateMemberReleaseGate(value);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.blockers.includes('APPROVAL_DUPLICATE'));
});
