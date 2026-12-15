import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

let subject = {};
try {
  subject = await import('./identity-snapshot-assembly.mjs');
} catch {}

const assemble = subject.assembleAnonymousIdentitySnapshot;
const hash = value => createHash('sha256').update(value).digest('hex');
const sourceFields = {
  hq: 'hqMemberKey',
  shopify: 'shopifyCustomerKey',
  line: 'lineSubjectKey',
  refill: 'refillMemberKey',
};
const revisions = {
  hq: '1'.repeat(64),
  shopify: '2'.repeat(64),
  line: '3'.repeat(64),
  refill: '4'.repeat(64),
};

function identityRecord(source, name, changes = {}) {
  return {
    source,
    recordKey: hash(`${source}:record:${name}`),
    hqMemberKey: null,
    shopifyCustomerKey: null,
    lineSubjectKey: null,
    refillMemberKey: null,
    [sourceFields[source]]: hash(`${source}:stable:${name}`),
    ...changes,
  };
}

function batch(source, changes = {}) {
  return {
    source,
    revision: revisions[source],
    capturedAt: 1_800_000_000_100,
    records: [identityRecord(source, 'one')],
    missingReasons: {},
    ...changes,
  };
}

function receipt(changes = {}) {
  return {
    capturedFrom: 1_800_000_000_000,
    capturedThrough: 1_800_000_001_000,
    sourceRevisions: { ...revisions },
    ...changes,
  };
}

function batches() {
  return ['line', 'refill', 'shopify', 'hq'].map(source => batch(source));
}

test('assembles all four sources in deterministic order and detaches the audit snapshot', () => {
  const input = batches();
  const result = assemble?.(input, receipt());

  assert.equal(result?.complete, true);
  assert.equal(result?.errorFree, true);
  assert.equal(result?.anonymous, true);
  assert.equal(result?.asOf, 1_800_000_001_000);
  assert.deepEqual(result?.sourceRevisions, revisions);
  assert.deepEqual(result?.records.map(record => record.source), [
    'hq', 'shopify', 'line', 'refill',
  ]);
  assert.equal(result?.records.length, 4);

  input[0].records[0].lineSubjectKey = hash('mutated');
  input[0].missingReasons.source_null = 99;
  assert.equal(result?.records[2].lineSubjectKey, hash('line:stable:one'));
  assert.equal(JSON.stringify(result).includes('mutated'), false);
  assert.equal(Object.hasOwn(result, 'missingReasons'), false);
});

test('fails closed when a source is missing, duplicated or unknown', () => {
  const valid = batches();
  const cases = [
    valid.slice(1),
    [...valid, batch('hq')],
    [...valid.slice(0, 3), { ...batch('hq'), source: 'phone' }],
  ];

  for (const value of cases)
    assert.equal(assemble?.(value, receipt()), null);
});

test('fails closed when source revisions do not match the audit receipt', () => {
  const wrongBatch = batches();
  wrongBatch[0].revision = 'line-revision-stale';
  const wrongReceipt = receipt({
    sourceRevisions: { ...revisions, refill: 'refill-revision-other' },
  });

  assert.equal(assemble?.(wrongBatch, receipt()), null);
  assert.equal(assemble?.(batches(), wrongReceipt), null);
  assert.equal(assemble?.(batches(), receipt({ sourceRevisions: { ...revisions, hq: '' } })), null);
});

test('rejects raw or noncanonical revisions even when batch and receipt match', () => {
  for (const unsafeRevision of [
    'line-revision-raw',
    'A'.repeat(64),
    ` ${'a'.repeat(64)}`,
  ]) {
    const unsafeBatches = batches();
    unsafeBatches[0].revision = unsafeRevision;
    const unsafeReceipt = receipt({
      sourceRevisions: { ...revisions, line: unsafeRevision },
    });

    assert.equal(assemble?.(unsafeBatches, unsafeReceipt), null);
  }
});

test('fails closed when capture evidence falls outside the declared window', () => {
  const before = batches();
  before[0].capturedAt = 1_799_999_999_999;
  const after = batches();
  after[1].capturedAt = 1_800_000_001_001;

  assert.equal(assemble?.(before, receipt()), null);
  assert.equal(assemble?.(after, receipt()), null);
  assert.equal(assemble?.(batches(), receipt({ capturedFrom: 2, capturedThrough: 1 })), null);
});

test('revalidates normalized rows and rejects raw, identifiable or cross-source records', () => {
  const raw = batches();
  raw[0].records[0].lineSubjectKey = 'raw-line-id';
  const identifiable = batches();
  identifiable[0].records[0].email = 'person@example.test';
  const wrongSource = batches();
  wrongSource[0].records[0].source = 'hq';
  const duplicate = batches();
  duplicate[0].records.push({ ...duplicate[0].records[0] });

  for (const value of [raw, identifiable, wrongSource, duplicate])
    assert.equal(assemble?.(value, receipt()), null);
});

test('requires anonymous missing-reason totals to match missing own stable keys', () => {
  const valid = batches();
  valid[3] = batch('hq', {
    records: [identityRecord('hq', 'missing', { hqMemberKey: null })],
    missingReasons: { source_null: 1 },
  });
  const mismatch = structuredClone(valid);
  mismatch[3].missingReasons.source_null = 0;
  const unknownReason = structuredClone(valid);
  unknownReason[3].missingReasons = { phone_match_failed: 1 };

  assert.equal(assemble?.(valid, receipt())?.records[0].hqMemberKey, null);
  assert.equal(assemble?.(mismatch, receipt()), null);
  assert.equal(assemble?.(unknownReason, receipt()), null);
});

test('accepts a complete four-source zero-row snapshot without inventing identities', () => {
  const empty = ['hq', 'shopify', 'line', 'refill'].map(source => batch(source, {
    records: [],
    missingReasons: {},
  }));
  const result = assemble?.(empty, receipt());

  assert.deepEqual(result?.records, []);
  assert.equal(result?.asOf, 1_800_000_001_000);
});

test('accepts the current adapters anonymous source summaries and omits them from the snapshot', () => {
  const input = batches();
  input[3].memberNumberStats = {
    records: 1, present: 1, missing: 0, uniqueRows: 1,
    duplicateRows: 0, duplicateGroups: 0, missingReasons: {},
  };
  input[0].relationshipStats = {
    friend: 1, blocked: 0, unfollowed: 0, deleted: 0, unknown: 0,
  };
  input[0].bindingStats = { current: 1, revoked: 0, neverBound: 0 };
  input[1].lifecycleStats = { active: 1, closed: 0, reviewRequired: 0, unknown: 0 };
  input[1].relationStats = {
    records: 1, originalStoreLinks: 1, petLinks: 2, multiPetMembers: 1,
    activityLinks: 0, shoppingLedgerLinks: 1, refillLedgerLinks: 1,
    recordsWithBothLedgers: 1,
  };

  const result = assemble(input, receipt());

  assert.equal(result.records.length, 4);
  assert.equal(JSON.stringify(result).includes('memberNumberStats'), false);
  assert.equal(JSON.stringify(result).includes('relationshipStats'), false);
  assert.equal(JSON.stringify(result).includes('relationStats'), false);
});

test('rejects unknown or identifiable source summary fields', () => {
  const extraBatchField = batches();
  extraBatchField[0].displayName = '匿名也不可進入邊界';
  const extraSummaryField = batches();
  extraSummaryField[0].relationshipStats = {
    friend: 1, blocked: 0, unfollowed: 0, deleted: 0, unknown: 0,
    latestMessage: '不可接受',
  };

  assert.equal(assemble(extraBatchField, receipt()), null);
  assert.equal(assemble(extraSummaryField, receipt()), null);
});
