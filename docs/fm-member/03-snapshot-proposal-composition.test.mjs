import assert from 'node:assert/strict';
import test from 'node:test';

let subject = {};
try {
  subject = await import('./03-snapshot-proposal-composition.mjs');
} catch {}

const compose = subject.createBindingProposalReviewFromSnapshot;
const digest = character => character.repeat(64);
const identityField = {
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
    [identityField[source]]: digest(key),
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
    records: [record('hq', 'a'), record('shopify', 'b'), record('line', 'c')],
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

function input(changes = {}) {
  return {
    snapshot: snapshot(),
    evidence: evidence(),
    evaluatedAt: 100,
    maxAgeSeconds: 30,
    ...changes,
  };
}

test('composes valid anonymous evidence but remains blocked for human approvals', () => {
  const result = compose?.(input());

  assert.deepEqual(result?.evidence, {
    decision: 'accepted-anonymous-receipts',
    sourceCount: 4,
    rowCount: 3,
  });
  assert.deepEqual(result?.assessment, {
    decision: 'blocked',
    blockers: ['APPROVALS_INCOMPLETE'],
    schemaMutationAuthorized: false,
  });
  assert.deepEqual(result?.proposal?.approvals, []);
});

test('rejects evaluation before the completed snapshot', () => {
  const result = compose?.(input({ evaluatedAt: 99 }));

  assert.deepEqual(result?.evidence, {
    decision: 'blocked',
    blockers: ['MANIFEST_INPUT_INVALID'],
    sourceCount: 0,
    rowCount: 0,
  });
  assert.equal(result?.proposal, null);
  assert.equal(result?.assessment?.schemaMutationAuthorized, false);
});

test('rejects caller-supplied approvals instead of forwarding them', () => {
  const result = compose?.(input({ approvals: ['data-owner', 'security', 'oms'] }));

  assert.deepEqual(result?.assessment, {
    decision: 'blocked',
    blockers: ['MANIFEST_INPUT_INVALID'],
    schemaMutationAuthorized: false,
  });
  assert.equal(result?.proposal, null);
});

test('blocks incomplete read-only evidence without emitting a proposal', () => {
  const result = compose?.(input({ evidence: evidence({
    readOnly: { hq: true, shopify: true, line: false, refill: true },
  }) }));

  assert.deepEqual(result?.evidence, {
    decision: 'blocked',
    blockers: ['SOURCE_EVIDENCE_INCOMPLETE'],
    sourceCount: 0,
    rowCount: 0,
  });
  assert.equal(result?.proposal, null);
  assert.equal(result?.assessment?.schemaMutationAuthorized, false);
});

test('returns an immutable summary without snapshot records or evidence digests', () => {
  const result = compose?.(input());
  const serialized = JSON.stringify(result);

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result?.proposal), true);
  assert.equal(serialized.includes(digest('a')), false);
  assert.equal(serialized.includes(digest('5')), false);
  assert.equal(serialized.includes('records'), false);
});
