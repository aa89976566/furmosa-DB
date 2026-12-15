import assert from 'node:assert/strict';
import test from 'node:test';
import * as lineExtractor from './line-identity-extractor.mjs';

const key = character => character.repeat(64);
const CHANNEL = key('a');
const OTHER_CHANNEL = key('b');
const REVISION = key('c');

function lineRecord(recordKey = key('1'), lineSubjectKey = key('2'), values = {}) {
  return {
    recordKey,
    channelScopeKey: CHANNEL,
    subjectState: 'present',
    lineSubjectKey,
    relationshipState: 'friend',
    bindingState: 'current',
    bindingGeneration: 1,
    links: { hqMemberKey: key('3') },
    ...values,
  };
}

function snapshot(records = [lineRecord()], values = {}) {
  return {
    anonymous: true,
    errorFree: true,
    access: 'granted',
    channelScopeKey: CHANNEL,
    revisionReceipt: {
      revisionKey: REVISION,
      channelScopeKey: CHANNEL,
      status: 'completed',
      capturedAt: 1_800_000_000_000,
      recordCount: records.length,
    },
    pagination: {
      mode: 'cursor',
      pages: 1,
      terminal: true,
      truncated: false,
      repeatedCursor: false,
    },
    records,
    ...values,
  };
}

test('normalizes a channel-scoped current LINE subject without exposing channel scope', () => {
  assert.equal(typeof lineExtractor.prepareLineIdentitySnapshot, 'function');
  const result = lineExtractor.prepareLineIdentitySnapshot(snapshot());

  assert.equal(result.records[0].lineSubjectKey, key('2'));
  assert.equal(result.records[0].hqMemberKey, key('3'));
  assert.deepEqual(result.relationshipStats, {
    friend: 1, blocked: 0, unfollowed: 0, deleted: 0, unknown: 0,
  });
  assert.deepEqual(result.bindingStats, { current: 1, revoked: 0, neverBound: 0 });
  assert.equal('channelScopeKey' in result, false);
  assert.equal(JSON.stringify(result).includes(CHANNEL), false);
});

test('keeps blocked and unfollowed relationship evidence separate from identity binding', () => {
  const result = lineExtractor.prepareLineIdentitySnapshot(snapshot([
    lineRecord(key('1'), key('4'), { relationshipState: 'blocked' }),
    lineRecord(key('2'), key('5'), { relationshipState: 'unfollowed', links: {} }),
  ]));

  assert.deepEqual(result.records.map(record => record.lineSubjectKey), [key('4'), key('5')]);
  assert.deepEqual(result.relationshipStats, {
    friend: 0, blocked: 1, unfollowed: 1, deleted: 0, unknown: 0,
  });
  assert.deepEqual(result.bindingStats, { current: 2, revoked: 0, neverBound: 0 });
});

test('requires a revoked old subject to drop every cross-system link', () => {
  const revoked = lineRecord(key('1'), key('4'), {
    relationshipState: 'blocked', bindingState: 'revoked', bindingGeneration: 1, links: {},
  });
  const current = lineRecord(key('2'), key('5'), {
    bindingGeneration: 2, links: { hqMemberKey: key('6') },
  });
  const result = lineExtractor.prepareLineIdentitySnapshot(snapshot([revoked, current]));

  assert.equal(result.records[0].lineSubjectKey, key('4'));
  assert.equal(result.records[0].hqMemberKey, null);
  assert.equal(result.records[1].hqMemberKey, key('6'));
  assert.deepEqual(result.bindingStats, { current: 1, revoked: 1, neverBound: 0 });

  const linkedRevoked = { ...revoked, links: { hqMemberKey: key('6') } };
  assert.equal(lineExtractor.prepareLineIdentitySnapshot(snapshot([linkedRevoked])), null);
});

test('rejects links or nonzero generations on a never-bound LINE subject', () => {
  const valid = lineRecord(key('1'), key('4'), {
    bindingState: 'never_bound', bindingGeneration: 0, links: {},
  });
  assert.notEqual(lineExtractor.prepareLineIdentitySnapshot(snapshot([valid])), null);

  assert.equal(lineExtractor.prepareLineIdentitySnapshot(snapshot([
    { ...valid, links: { shopifyCustomerKey: key('5') } },
  ])), null);
  assert.equal(lineExtractor.prepareLineIdentitySnapshot(snapshot([
    { ...valid, bindingGeneration: 1 },
  ])), null);
  assert.equal(lineExtractor.prepareLineIdentitySnapshot(snapshot([
    { ...lineRecord(), bindingGeneration: 0 },
  ])), null);
});

test('records a deleted missing subject without inventing a replacement identity', () => {
  const result = lineExtractor.prepareLineIdentitySnapshot(snapshot([
    lineRecord(key('1'), null, {
      subjectState: 'not_retained', relationshipState: 'deleted',
      bindingState: 'revoked', bindingGeneration: 1, links: {},
    }),
  ]));

  assert.equal(result.records[0].lineSubjectKey, null);
  assert.equal(result.records[0].hqMemberKey, null);
  assert.deepEqual(result.missingReasons, { not_retained: 1 });
  assert.deepEqual(result.relationshipStats, {
    friend: 0, blocked: 0, unfollowed: 0, deleted: 1, unknown: 0,
  });
});

test('rejects another channel and incomplete revision or pagination evidence', () => {
  const receiptMismatch = snapshot();
  receiptMismatch.revisionReceipt.channelScopeKey = OTHER_CHANNEL;
  assert.equal(lineExtractor.prepareLineIdentitySnapshot(receiptMismatch), null);

  const recordMismatch = snapshot([
    lineRecord(key('1'), key('2'), { channelScopeKey: OTHER_CHANNEL }),
  ]);
  assert.equal(lineExtractor.prepareLineIdentitySnapshot(recordMismatch), null);

  const changes = [
    value => { value.revisionReceipt.status = 'running'; },
    value => { value.revisionReceipt.revisionKey = 'raw-revision'; },
    value => { value.revisionReceipt.recordCount = 2; },
    value => { value.pagination.mode = 'offset'; },
    value => { value.pagination.pages = 0; },
    value => { value.pagination.terminal = false; },
    value => { value.pagination.truncated = true; },
    value => { value.pagination.repeatedCursor = true; },
    value => { value.pagination.nextCursor = 'must-not-be-retained'; },
  ];
  for (const change of changes) {
    const value = snapshot(); change(value);
    assert.equal(lineExtractor.prepareLineIdentitySnapshot(value), null);
  }
});

test('rejects PII, raw subjects, own-field links and contradictory states', () => {
  const cases = [
    [{ ...lineRecord(), displayName: '測試會員' }],
    [{ ...lineRecord(), phone: '0900000000' }],
    [{ ...lineRecord(), messageText: '會員編號 123' }],
    [{ ...lineRecord(), webhookPayload: {} }],
    [{ ...lineRecord(), lineSubjectKey: 'U-raw-line-user-id' }],
    [{ ...lineRecord(), links: { lineSubjectKey: key('8') } }],
    [{ ...lineRecord(), subjectState: 'source_null' }],
    [{ ...lineRecord(), bindingState: 'revoked' }],
    [{ ...lineRecord(), relationshipState: 'deleted' }],
  ];
  for (const records of cases)
    assert.equal(lineExtractor.prepareLineIdentitySnapshot(snapshot(records)), null);
});

test('returns a detached result that cannot be changed through the input snapshot', () => {
  const input = snapshot();
  const result = lineExtractor.prepareLineIdentitySnapshot(input);
  input.records[0].lineSubjectKey = key('9');
  input.records[0].links.hqMemberKey = key('8');

  assert.equal(result.records[0].lineSubjectKey, key('2'));
  assert.equal(result.records[0].hqMemberKey, key('3'));
});

