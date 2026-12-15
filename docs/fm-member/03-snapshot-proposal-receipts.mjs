const systems = ['hq', 'shopify', 'line', 'refill'];
const identityFields = ['hqMemberKey', 'shopifyCustomerKey', 'lineSubjectKey', 'refillMemberKey'];
const snapshotFields = new Set([
  'complete', 'errorFree', 'anonymous', 'asOf', 'sourceRevisions', 'records',
]);
const evidenceFields = new Set(['scopeDigests', 'capturedAt', 'readOnly']);
const revisionFields = new Set(systems);
const recordFields = new Set(['source', 'recordKey', ...identityFields]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, fields) => object(value) &&
  Object.keys(value).length === fields.size && Object.keys(value).every(key => fields.has(key));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;

function snapshotCounts(snapshot) {
  if (!exactFields(snapshot, snapshotFields) || snapshot.complete !== true ||
      snapshot.errorFree !== true || snapshot.anonymous !== true || !natural(snapshot.asOf) ||
      !exactFields(snapshot.sourceRevisions, revisionFields) ||
      !systems.every(source => digest(snapshot.sourceRevisions[source])) ||
      !Array.isArray(snapshot.records)) return null;

  const counts = Object.fromEntries(systems.map(source => [source, 0]));
  const seen = new Set();
  for (const record of snapshot.records) {
    if (!exactFields(record, recordFields) || !systems.includes(record.source) ||
        !digest(record.recordKey) ||
        identityFields.some(field => record[field] !== null && !digest(record[field]))) return null;
    const identity = `${record.source}:${record.recordKey}`;
    if (seen.has(identity)) return null;
    seen.add(identity);
    counts[record.source] += 1;
  }
  return counts;
}

function validEvidence(evidence, asOf) {
  return exactFields(evidence, evidenceFields) &&
    exactFields(evidence.scopeDigests, revisionFields) &&
    exactFields(evidence.capturedAt, revisionFields) &&
    exactFields(evidence.readOnly, revisionFields) &&
    systems.every(source => digest(evidence.scopeDigests[source]) &&
      natural(evidence.capturedAt[source]) && evidence.capturedAt[source] <= asOf &&
      evidence.readOnly[source] === true);
}

export function createProposalReceiptsFromSnapshot(snapshot, evidence) {
  const counts = snapshotCounts(snapshot);
  if (!counts || !validEvidence(evidence, snapshot.asOf)) return null;

  return Object.freeze(systems.map(source => Object.freeze({
    source,
    scopeDigest: evidence.scopeDigests[source],
    revisionDigest: snapshot.sourceRevisions[source],
    capturedAt: evidence.capturedAt[source],
    rowCount: counts[source],
    complete: true,
    errorFree: true,
    anonymous: true,
    readOnly: evidence.readOnly[source],
  })));
}
