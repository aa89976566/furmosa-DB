import assert from 'node:assert/strict';
import test from 'node:test';

let subject = {};
try {
  subject = await import('./03-snapshot-proposal-receipts.mjs');
} catch {}

const createReceipts = subject.createProposalReceiptsFromSnapshot;
const digest = character => character.repeat(64);
const fields = {
  hq: 'hqMemberKey',
  shopify: 'shopifyCustomerKey',
  line: 'lineSubjectKey',
  refill: 'refillMemberKey',
};

function record(source, key) {
  return {
    source,
    recordKey: digest(key),
    hqMemberKey: null,
    shopifyCustomerKey: null,
    lineSubjectKey: null,
    refillMemberKey: null,
    [fields[source]]: digest(key),
  };
}

function snapshot(changes = {}) {
  return {
    complete: true,
    errorFree: true,
    anonymous: true,
    asOf: 100,
    sourceRevisions: {
      hq: digest('1'),
      shopify: digest('2'),
      line: digest('3'),
      refill: digest('4'),
    },
    records: [
      record('hq', 'a'),
      record('hq', 'b'),
      record('shopify', 'c'),
      record('line', 'd'),
    ],
    ...changes,
  };
}

function evidence(changes = {}) {
  return {
    scopeDigests: {
      hq: digest('5'),
      shopify: digest('6'),
      line: digest('7'),
      refill: digest('8'),
    },
    capturedAt: { hq: 90, shopify: 91, line: 92, refill: 93 },
    readOnly: { hq: true, shopify: true, line: true, refill: true },
    ...changes,
  };
}

test('projects one exact anonymous receipt per source without carrying records', () => {
  const result = createReceipts?.(snapshot(), evidence());

  assert.deepEqual(result, [
    {
      source: 'hq', scopeDigest: digest('5'), revisionDigest: digest('1'),
      capturedAt: 90, rowCount: 2, complete: true, errorFree: true,
      anonymous: true, readOnly: true,
    },
    {
      source: 'shopify', scopeDigest: digest('6'), revisionDigest: digest('2'),
      capturedAt: 91, rowCount: 1, complete: true, errorFree: true,
      anonymous: true, readOnly: true,
    },
    {
      source: 'line', scopeDigest: digest('7'), revisionDigest: digest('3'),
      capturedAt: 92, rowCount: 1, complete: true, errorFree: true,
      anonymous: true, readOnly: true,
    },
    {
      source: 'refill', scopeDigest: digest('8'), revisionDigest: digest('4'),
      capturedAt: 93, rowCount: 0, complete: true, errorFree: true,
      anonymous: true, readOnly: true,
    },
  ]);
  assert.equal(JSON.stringify(result).includes('recordKey'), false);
});

test('rejects malformed or identifiable snapshots instead of trusting their completion flags', () => {
  const cases = [
    snapshot({ complete: false }),
    snapshot({ records: null }),
    snapshot({ sourceRevisions: { ...snapshot().sourceRevisions, line: 'raw-revision' } }),
    snapshot({ records: [{ ...record('line', 'd'), email: 'hidden@example.test' }] }),
    snapshot({ records: [{ ...record('line', 'd'), lineSubjectKey: 'raw-line-id' }] }),
    snapshot({ records: [{ ...record('line', 'd'), source: 'phone' }] }),
    snapshot({ records: [record('line', 'd'), record('line', 'd')] }),
    snapshot({ operator: 'hidden' }),
  ];

  for (const value of cases) {
    let result;
    assert.doesNotThrow(() => { result = createReceipts(value, evidence()); });
    assert.equal(result, null);
  }
});

test('requires exact anonymous audit evidence and never invents read-only or capture claims', () => {
  const cases = [
    null,
    evidence({ actor: 'hidden' }),
    evidence({ scopeDigests: { ...evidence().scopeDigests, hq: 'raw-scope' } }),
    evidence({ scopeDigests: { ...evidence().scopeDigests, extra: digest('9') } }),
    evidence({ capturedAt: { ...evidence().capturedAt, line: -1 } }),
    evidence({ capturedAt: { ...evidence().capturedAt, line: 101 } }),
    evidence({ readOnly: { ...evidence().readOnly, refill: false } }),
    evidence({ readOnly: { hq: true, shopify: true, line: true } }),
  ];

  for (const value of cases) {
    let result;
    assert.doesNotThrow(() => { result = createReceipts(snapshot(), value); });
    assert.equal(result, null);
  }
});

test('returns detached immutable receipts so later evidence changes cannot alter review input', () => {
  const audit = evidence();
  const result = createReceipts(snapshot({ records: [] }), audit);

  audit.scopeDigests.hq = digest('9');
  audit.capturedAt.hq = 0;
  assert.equal(result[0].scopeDigest, digest('5'));
  assert.equal(result[0].capturedAt, 90);
  assert.equal(result[0].rowCount, 0);
  assert.throws(() => { result[0].rowCount = 99; }, TypeError);
  assert.throws(() => result.push({}), TypeError);
});
