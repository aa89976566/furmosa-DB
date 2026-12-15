import assert from 'node:assert/strict';
import test from 'node:test';

let subject = {};
try {
  subject = await import('./identity-readonly-audit-manifest.mjs');
} catch {}

const createManifest = subject.createIdentityReadOnlyAuditManifest;
const revisions = {
  hq: '1'.repeat(64),
  shopify: '2'.repeat(64),
  line: '3'.repeat(64),
  refill: '4'.repeat(64),
};
const authorizations = {
  hq: '5'.repeat(64),
  shopify: '6'.repeat(64),
  line: '7'.repeat(64),
  refill: '8'.repeat(64),
};

function ready(source, changes = {}) {
  return {
    source,
    status: 'read_only',
    anonymousOnly: true,
    writesDisabled: true,
    autoMergeDisabled: true,
    authorizationDigest: authorizations[source],
    revisionDigest: revisions[source],
    blockedReason: null,
    ...changes,
  };
}

function unavailable(source, blockedReason = 'permission_missing', changes = {}) {
  return {
    source,
    status: 'unavailable',
    anonymousOnly: true,
    writesDisabled: true,
    autoMergeDisabled: true,
    authorizationDigest: null,
    revisionDigest: null,
    blockedReason,
    ...changes,
  };
}

function allReady() {
  return ['line', 'refill', 'shopify', 'hq'].map(source => ready(source));
}

test('creates a deterministic executable manifest only when all four sources are read-only', () => {
  assert.equal(typeof createManifest, 'function');
  const input = allReady();
  const result = createManifest(input);

  assert.deepEqual(result, {
    ready: true,
    readOnly: true,
    anonymousOnly: true,
    writesDisabled: true,
    autoMergeDisabled: true,
    sources: [
      { source: 'hq', status: 'read_only', authorizationDigest: authorizations.hq, revisionDigest: revisions.hq, blockedReason: null },
      { source: 'shopify', status: 'read_only', authorizationDigest: authorizations.shopify, revisionDigest: revisions.shopify, blockedReason: null },
      { source: 'line', status: 'read_only', authorizationDigest: authorizations.line, revisionDigest: revisions.line, blockedReason: null },
      { source: 'refill', status: 'read_only', authorizationDigest: authorizations.refill, revisionDigest: revisions.refill, blockedReason: null },
    ],
  });

  input[0].revisionDigest = '9'.repeat(64);
  assert.equal(result.sources[2].revisionDigest, revisions.line);
});

test('keeps unavailable sources blocked with stable reasons and no invented revision', () => {
  const input = allReady();
  input[0] = unavailable('line', 'permission_missing');
  input[1] = unavailable('refill', 'approved_export_missing');
  input[2] = unavailable('shopify', 'source_contract_unverified');

  const result = createManifest(input);

  assert.equal(result.ready, false);
  assert.deepEqual(result.sources.slice(1).map(source => ({
    source: source.source,
    revisionDigest: source.revisionDigest,
    blockedReason: source.blockedReason,
  })), [
    { source: 'shopify', revisionDigest: null, blockedReason: 'source_contract_unverified' },
    { source: 'line', revisionDigest: null, blockedReason: 'permission_missing' },
    { source: 'refill', revisionDigest: null, blockedReason: 'approved_export_missing' },
  ]);
});

test('fails closed when a source is missing, duplicated or unknown', () => {
  const valid = allReady();
  const cases = [
    valid.slice(1),
    [...valid, ready('hq')],
    [...valid.slice(0, 3), { ...ready('hq'), source: 'phone' }],
  ];

  for (const value of cases)
    assert.equal(createManifest(value), null);
});

test('rejects any source that does not prove all three safety guards', () => {
  for (const field of ['anonymousOnly', 'writesDisabled', 'autoMergeDisabled']) {
    const input = allReady();
    input[0][field] = false;
    assert.equal(createManifest(input), null);
  }
});

test('rejects raw, noncanonical or absent revision evidence for read-only access', () => {
  for (const revisionDigest of ['raw-revision', 'A'.repeat(64), null]) {
    const input = allReady();
    input[0].revisionDigest = revisionDigest;
    assert.equal(createManifest(input), null);
  }
});

test('requires a separate canonical authorization receipt for read-only access', () => {
  for (const authorizationDigest of ['caller-approved', 'F'.repeat(64), null]) {
    const input = allReady();
    input[0].authorizationDigest = authorizationDigest;
    assert.equal(createManifest(input), null);
  }
});

test('rejects contradictory availability evidence', () => {
  const readyWithReason = allReady();
  readyWithReason[0].blockedReason = 'permission_missing';
  const blockedWithRevision = allReady();
  blockedWithRevision[0] = unavailable('line', 'permission_missing', {
    revisionDigest: revisions.line,
  });
  const blockedWithAuthorization = allReady();
  blockedWithAuthorization[0] = unavailable('line', 'permission_missing', {
    authorizationDigest: authorizations.line,
  });
  const blockedWithoutReason = allReady();
  blockedWithoutReason[0] = unavailable('line', null);

  for (const value of [
    readyWithReason, blockedWithRevision, blockedWithAuthorization, blockedWithoutReason,
  ])
    assert.equal(createManifest(value), null);
});

test('rejects unknown blocked reasons, records, identifiers and extra fields', () => {
  const unknownReason = allReady();
  unknownReason[0] = unavailable('line', 'phone_match_failed');
  const records = allReady();
  records[0].records = [{ phone: 'synthetic-but-forbidden' }];
  const identifier = allReady();
  identifier[0].lineUserId = 'raw-line-id';

  for (const value of [unknownReason, records, identifier])
    assert.equal(createManifest(value), null);
});
