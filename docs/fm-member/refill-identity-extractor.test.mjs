import assert from 'node:assert/strict';
import test from 'node:test';
import * as refillExtractor from './refill-identity-extractor.mjs';

const key = character => character.repeat(64);
const PROGRAM = key('a');
const OTHER_PROGRAM = key('b');
const REVISION = key('c');

function relations(values = {}) {
  return {
    originalStoreKeys: [key('4')],
    petKeys: [key('5')],
    activityKeys: [key('6')],
    shoppingLedgerKeys: [key('7')],
    refillLedgerKeys: [key('8')],
    ...values,
  };
}

function refillRecord(recordKey = key('1'), refillMemberKey = key('2'), values = {}) {
  return {
    recordKey,
    programScopeKey: PROGRAM,
    memberState: 'present',
    refillMemberKey,
    lifecycleState: 'active',
    links: { hqMemberKey: key('3') },
    relations: relations(),
    ...values,
  };
}

function snapshot(records = [refillRecord()], values = {}) {
  return {
    anonymous: true,
    errorFree: true,
    access: 'granted',
    programScopeKey: PROGRAM,
    revisionReceipt: {
      revisionKey: REVISION,
      programScopeKey: PROGRAM,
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

test('normalizes an active refill member without exposing program scope', () => {
  assert.equal(typeof refillExtractor.prepareRefillIdentitySnapshot, 'function');
  const result = refillExtractor.prepareRefillIdentitySnapshot(snapshot());

  assert.equal(result.records[0].refillMemberKey, key('2'));
  assert.equal(result.records[0].hqMemberKey, key('3'));
  assert.equal('programScopeKey' in result, false);
  assert.equal(JSON.stringify(result).includes(PROGRAM), false);
});

test('aggregates stores, multi-pet, activity and separate point ledgers without leaking digests', () => {
  const input = snapshot([
    refillRecord(key('1'), key('2'), {
      relations: relations({ petKeys: [key('5'), key('9')] }),
    }),
    refillRecord(key('a'), key('b'), {
      links: {},
      relations: relations({
        originalStoreKeys: [key('d'), key('e')],
        petKeys: [],
        activityKeys: [],
        shoppingLedgerKeys: [],
      }),
    }),
  ]);
  const result = refillExtractor.prepareRefillIdentitySnapshot(input);

  assert.deepEqual(result.relationStats, {
    records: 2,
    originalStoreLinks: 3,
    petLinks: 2,
    multiPetMembers: 1,
    activityLinks: 1,
    shoppingLedgerLinks: 1,
    refillLedgerLinks: 2,
    recordsWithBothLedgers: 1,
  });
  for (const digestValue of [key('4'), key('5'), key('6'), key('7'), key('8'), key('9'), key('d'), key('e')])
    assert.equal(JSON.stringify(result).includes(digestValue), false);
});

test('does not let stores, pets or refill history stand in for a missing member identity', () => {
  const validMissing = refillRecord(key('1'), null, {
    memberState: 'not_retained',
    lifecycleState: 'unknown',
    links: {},
    relations: relations({
      originalStoreKeys: [], petKeys: [], activityKeys: [],
      shoppingLedgerKeys: [], refillLedgerKeys: [],
    }),
  });
  const result = refillExtractor.prepareRefillIdentitySnapshot(snapshot([validMissing]));
  assert.equal(result.records[0].refillMemberKey, null);
  assert.deepEqual(result.missingReasons, { not_retained: 1 });

  for (const field of Object.keys(relations())) {
    const invalid = structuredClone(validMissing);
    invalid.relations[field] = [key('f')];
    assert.equal(refillExtractor.prepareRefillIdentitySnapshot(snapshot([invalid])), null);
  }
});

test('requires non-active lifecycle records to drop every cross-system link', () => {
  const records = [
    refillRecord(key('1'), key('2'), { lifecycleState: 'closed', links: {} }),
    refillRecord(key('a'), key('b'), { lifecycleState: 'review_required', links: {} }),
    refillRecord(key('c'), key('d'), { lifecycleState: 'unknown', links: {} }),
  ];
  const result = refillExtractor.prepareRefillIdentitySnapshot(snapshot(records));
  assert.deepEqual(result.lifecycleStats, {
    active: 0, closed: 1, reviewRequired: 1, unknown: 1,
  });

  for (const lifecycleState of ['closed', 'review_required', 'unknown'])
    assert.equal(refillExtractor.prepareRefillIdentitySnapshot(snapshot([
      refillRecord(key('1'), key('2'), { lifecycleState }),
    ])), null);
});

test('rejects duplicate relation digests instead of double-counting history', () => {
  for (const field of Object.keys(relations())) {
    const duplicate = relations();
    duplicate[field] = [key('f'), key('f')];
    assert.equal(refillExtractor.prepareRefillIdentitySnapshot(snapshot([
      refillRecord(key('1'), key('2'), { relations: duplicate }),
    ])), null);
  }
});

test('rejects another program and incomplete revision or pagination evidence', () => {
  const receiptMismatch = snapshot();
  receiptMismatch.revisionReceipt.programScopeKey = OTHER_PROGRAM;
  assert.equal(refillExtractor.prepareRefillIdentitySnapshot(receiptMismatch), null);

  const recordMismatch = snapshot([
    refillRecord(key('1'), key('2'), { programScopeKey: OTHER_PROGRAM }),
  ]);
  assert.equal(refillExtractor.prepareRefillIdentitySnapshot(recordMismatch), null);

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
    assert.equal(refillExtractor.prepareRefillIdentitySnapshot(value), null);
  }
});

test('rejects PII, raw IDs, own-field links and unknown relation shapes', () => {
  const cases = [
    [{ ...refillRecord(), name: '測試會員' }],
    [{ ...refillRecord(), phone: '0900000000' }],
    [{ ...refillRecord(), memberNumber: 'FM-123' }],
    [{ ...refillRecord(), storeName: '測試店' }],
    [{ ...refillRecord(), petName: '測試毛孩' }],
    [{ ...refillRecord(), refillMemberKey: 'raw-refill-member-id' }],
    [{ ...refillRecord(), links: { refillMemberKey: key('8') } }],
    [{ ...refillRecord(), lifecycleState: 'merged' }],
    [{ ...refillRecord(), relations: { ...relations(), orderKeys: [] } }],
    [{ ...refillRecord(), relations: { ...relations(), petKeys: ['raw-pet-id'] } }],
  ];
  for (const records of cases)
    assert.equal(refillExtractor.prepareRefillIdentitySnapshot(snapshot(records)), null);
});

test('returns a detached result that cannot be changed through the input snapshot', () => {
  const input = snapshot();
  const result = refillExtractor.prepareRefillIdentitySnapshot(input);
  input.records[0].refillMemberKey = key('9');
  input.records[0].links.hqMemberKey = key('8');
  input.records[0].relations.petKeys.push(key('7'));

  assert.equal(result.records[0].refillMemberKey, key('2'));
  assert.equal(result.records[0].hqMemberKey, key('3'));
  assert.equal(result.relationStats.petLinks, 1);
});
