import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as identityAudit from './identity-risk-audit.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const now = 1_800_000_000_000;
const fields = ['hqMemberKey', 'shopifyCustomerKey', 'lineSubjectKey', 'refillMemberKey'];

function row(source, name, values = {}) {
  return {
    source,
    recordKey: hash(source + ':' + name),
    hqMemberKey: null,
    shopifyCustomerKey: null,
    lineSubjectKey: null,
    refillMemberKey: null,
    ...values,
  };
}

function snapshot(records = []) {
  return {
    complete: true,
    errorFree: true,
    anonymous: true,
    asOf: now,
    sourceRevisions: { hq: 'hq-1', shopify: 'shopify-1', line: 'line-1', refill: 'refill-1' },
    records,
  };
}

test('classifies each source own key as unique, duplicate or missing', () => {
  assert.equal(typeof identityAudit.auditIdentitySnapshot, 'function');
  const result = identityAudit.auditIdentitySnapshot(snapshot([
    row('hq', '1', { hqMemberKey: hash('hq-a') }),
    row('hq', '2', { hqMemberKey: hash('hq-b') }),
    row('hq', '3', { hqMemberKey: hash('hq-a') }),
    row('hq', '4'),
    row('shopify', '1', { shopifyCustomerKey: hash('shopify-a') }),
    row('line', '1', { lineSubjectKey: hash('line-a') }),
    row('refill', '1', { refillMemberKey: hash('refill-a') }),
  ]));
  assert.deepEqual(result.systems.hq, {
    records: 4, present: 3, missing: 1, uniqueRows: 1, duplicateRows: 2, duplicateGroups: 1,
  });
  assert.deepEqual(result.systems.shopify, {
    records: 1, present: 1, missing: 0, uniqueRows: 1, duplicateRows: 0, duplicateGroups: 0,
  });
});

test('reports directional conflicts without proposing an automatic merge', () => {
  const result = identityAudit.auditIdentitySnapshot(snapshot([
    row('hq', '1', { hqMemberKey: hash('hq-a'), lineSubjectKey: hash('line-a') }),
    row('hq', '2', { hqMemberKey: hash('hq-a'), lineSubjectKey: hash('line-b') }),
  ]));
  assert.deepEqual(result.links.hqToLine, {
    evidenceRows: 2, consistentGroups: 0, conflictGroups: 1, conflictRows: 2,
  });
  assert.deepEqual(result.links.lineToHq, {
    evidenceRows: 2, consistentGroups: 2, conflictGroups: 0, conflictRows: 0,
  });
  assert.equal(result.totalConflictGroups, 1);
  assert.equal('mergeCandidates' in result, false);
});

test('repeated consistent evidence stays non-conflicting', () => {
  const result = identityAudit.auditIdentitySnapshot(snapshot([
    row('hq', '1', { hqMemberKey: hash('hq-a'), lineSubjectKey: hash('line-a') }),
    row('refill', '1', { hqMemberKey: hash('hq-a'), lineSubjectKey: hash('line-a') }),
  ]));
  assert.deepEqual(result.links.hqToLine, {
    evidenceRows: 2, consistentGroups: 1, conflictGroups: 0, conflictRows: 0,
  });
  assert.equal(result.totalConflictGroups, 0);
});

test('complete empty snapshots return verified zero counts, not unavailable', () => {
  const result = identityAudit.auditIdentitySnapshot(snapshot());
  assert.equal(result.records, 0);
  for (const system of ['hq', 'shopify', 'line', 'refill']) {
    assert.deepEqual(result.systems[system], {
      records: 0, present: 0, missing: 0, uniqueRows: 0, duplicateRows: 0, duplicateGroups: 0,
    });
  }
  assert.equal(result.totalConflictGroups, 0);
});

test('incomplete, failed, identifiable or stale-source snapshots fail closed', () => {
  for (const change of [
    value => { value.complete = false; },
    value => { value.errorFree = false; },
    value => { value.anonymous = false; },
    value => { value.asOf = -1; },
    value => { value.sourceRevisions.line = ''; },
    value => { delete value.sourceRevisions.refill; },
    value => { value.records = null; },
  ]) {
    const value = snapshot(); change(value);
    assert.equal(identityAudit.auditIdentitySnapshot(value), null);
  }
});

test('malformed digest keys, unknown sources and duplicate row identities fail closed', () => {
  const valid = row('hq', '1', { hqMemberKey: hash('hq-a') });
  const cases = [
    [{ ...valid, hqMemberKey: 'raw-member-number' }],
    [{ ...valid, source: 'phone' }],
    [valid, { ...valid }],
    [{ ...valid, lineSubjectKey: undefined }],
    [{ ...valid, email: 'person@example.test' }],
  ];
  for (const records of cases)
    assert.equal(identityAudit.auditIdentitySnapshot(snapshot(records)), null);
});

test('aggregate output never contains raw digest identities or source revisions', () => {
  const keys = Object.fromEntries(fields.map(field => [field, hash(field)]));
  const result = identityAudit.auditIdentitySnapshot(snapshot([row('hq', '1', keys)]));
  const json = JSON.stringify(result);
  for (const value of [...Object.values(keys), 'hq-1', 'shopify-1', 'line-1', 'refill-1'])
    assert.ok(!json.includes(value));
});

