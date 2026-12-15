import assert from 'node:assert/strict';
import test from 'node:test';
import * as hqExtractor from './hq-identity-extractor.mjs';

const key = character => character.repeat(64);
const TENANT = key('a');
const OTHER_TENANT = key('b');
const REVISION = key('c');

function hqRecord(recordKey = key('1'), customerStableKey = key('2'), values = {}) {
  return {
    recordKey,
    tenantScopeKey: TENANT,
    stableState: 'present',
    customerStableKey,
    memberNumberState: 'present',
    memberNumberKey: key('3'),
    links: {},
    ...values,
  };
}

function snapshot(records = [hqRecord()], values = {}) {
  return {
    anonymous: true,
    errorFree: true,
    access: 'granted',
    tenantScopeKey: TENANT,
    revisionReceipt: {
      revisionKey: REVISION,
      tenantScopeKey: TENANT,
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

test('keeps HQ stable identities unique while reporting duplicate display member numbers', () => {
  assert.equal(typeof hqExtractor.prepareHqIdentitySnapshot, 'function');
  const duplicateMemberNumber = key('d');
  const result = hqExtractor.prepareHqIdentitySnapshot(snapshot([
    hqRecord(key('1'), key('4'), { memberNumberKey: duplicateMemberNumber }),
    hqRecord(key('2'), key('5'), { memberNumberKey: duplicateMemberNumber }),
    hqRecord(key('3'), key('6'), {
      memberNumberState: 'field_absent', memberNumberKey: null,
    }),
  ]));

  assert.deepEqual(result.records.map(record => record.hqMemberKey), [key('4'), key('5'), key('6')]);
  assert.deepEqual(result.memberNumberStats, {
    records: 3,
    present: 2,
    missing: 1,
    uniqueRows: 0,
    duplicateRows: 2,
    duplicateGroups: 1,
    missingReasons: { source_field_absent: 1 },
  });
});

test('never promotes a display member number when the internal stable key is missing', () => {
  const result = hqExtractor.prepareHqIdentitySnapshot(snapshot([
    hqRecord(key('1'), null, {
      stableState: 'source_null', memberNumberKey: key('7'), links: {},
    }),
  ]));

  assert.equal(result.records[0].hqMemberKey, null);
  assert.equal(result.records[0].lineSubjectKey, null);
  assert.deepEqual(result.missingReasons, { source_null: 1 });
  assert.equal(JSON.stringify(result.records).includes(key('7')), false);
});

test('rejects a receipt or customer record from another HQ tenant scope', () => {
  const receiptMismatch = snapshot();
  receiptMismatch.revisionReceipt.tenantScopeKey = OTHER_TENANT;
  assert.equal(hqExtractor.prepareHqIdentitySnapshot(receiptMismatch), null);

  const recordMismatch = snapshot([hqRecord(key('1'), key('2'), { tenantScopeKey: OTHER_TENANT })]);
  assert.equal(hqExtractor.prepareHqIdentitySnapshot(recordMismatch), null);
});

test('requires a completed revision receipt and complete cursor or single-page evidence', () => {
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
    assert.equal(hqExtractor.prepareHqIdentitySnapshot(value), null);
  }

  const single = snapshot(); single.pagination.mode = 'single';
  assert.notEqual(hqExtractor.prepareHqIdentitySnapshot(single), null);
});

test('rejects contact fields, raw identifiers, own-field links and contradictory states', () => {
  const cases = [
    [{ ...hqRecord(), phone: '0900000000' }],
    [{ ...hqRecord(), name: '測試會員' }],
    [{ ...hqRecord(), memberNumberKey: 'HQ-000001' }],
    [{ ...hqRecord(), customerStableKey: 'raw-customer-id' }],
    [{ ...hqRecord(), stableState: 'source_null' }],
    [{ ...hqRecord(), memberNumberState: 'source_null' }],
    [{ ...hqRecord(), links: { hqMemberKey: key('8') } }],
  ];
  for (const records of cases)
    assert.equal(hqExtractor.prepareHqIdentitySnapshot(snapshot(records)), null);
});

test('returns a detached aggregate without tenant or member-number digests', () => {
  const memberNumberKey = key('d');
  const input = snapshot([hqRecord(key('1'), key('2'), { memberNumberKey })]);
  const result = hqExtractor.prepareHqIdentitySnapshot(input);
  input.records[0].customerStableKey = key('9');
  input.records[0].memberNumberKey = key('e');

  assert.equal(result.records[0].hqMemberKey, key('2'));
  assert.equal('tenantScopeKey' in result, false);
  assert.equal(JSON.stringify(result).includes(TENANT), false);
  assert.equal(JSON.stringify(result).includes(memberNumberKey), false);
});

