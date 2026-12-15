// Offline composition boundary for already-normalized anonymous identity
// batches. It revalidates the detached data and never proposes identity merges.
const systems = [
  { name: 'hq', field: 'hqMemberKey' },
  { name: 'shopify', field: 'shopifyCustomerKey' },
  { name: 'line', field: 'lineSubjectKey' },
  { name: 'refill', field: 'refillMemberKey' },
];
const systemByName = new Map(systems.map(system => [system.name, system]));
const identityFields = systems.map(system => system.field);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const coreBatchFields = ['source', 'revision', 'capturedAt', 'records', 'missingReasons'];
const sourceSummaryFields = {
  hq: ['memberNumberStats'],
  shopify: [],
  line: ['relationshipStats', 'bindingStats'],
  refill: ['lifecycleStats', 'relationStats'],
};
const receiptFields = new Set(['capturedFrom', 'capturedThrough', 'sourceRevisions']);
const revisionFields = new Set(systems.map(system => system.name));
const recordFields = new Set(['source', 'recordKey', ...identityFields]);
const missingReasons = new Set([
  'source_null', 'source_field_absent', 'not_retained', 'not_applicable',
]);
const memberNumberFields = new Set([
  'records', 'present', 'missing', 'uniqueRows', 'duplicateRows',
  'duplicateGroups', 'missingReasons',
]);
const relationshipFields = new Set(['friend', 'blocked', 'unfollowed', 'deleted', 'unknown']);
const bindingFields = new Set(['current', 'revoked', 'neverBound']);
const lifecycleFields = new Set(['active', 'closed', 'reviewRequired', 'unknown']);
const relationFields = new Set([
  'records', 'originalStoreLinks', 'petLinks', 'multiPetMembers', 'activityLinks',
  'shoppingLedgerLinks', 'refillLedgerLinks', 'recordsWithBothLedgers',
]);

function validReceipt(receipt) {
  if (!exactFields(receipt, receiptFields) ||
      !natural(receipt.capturedFrom) || !natural(receipt.capturedThrough) ||
      receipt.capturedFrom > receipt.capturedThrough ||
      !exactFields(receipt.sourceRevisions, revisionFields)) return false;
  return systems.every(system => text(receipt.sourceRevisions[system.name]));
}

function validMissingReasons(value, missing) {
  if (!plainObject(value) ||
      Object.keys(value).some(reason => !missingReasons.has(reason)) ||
      Object.values(value).some(count => !natural(count))) return false;
  return Object.values(value).reduce((total, count) => total + count, 0) === missing;
}

function naturalFields(value, fields) {
  return exactFields(value, fields) && Object.values(value).every(natural);
}

function validBatchFields(batch, optional) {
  const allowed = new Set([...coreBatchFields, ...optional]);
  return plainObject(batch) &&
    Object.keys(batch).every(field => allowed.has(field)) &&
    coreBatchFields.every(field => Object.hasOwn(batch, field)) &&
    (optional.every(field => !Object.hasOwn(batch, field)) ||
      optional.every(field => Object.hasOwn(batch, field)));
}

function validMemberNumberStats(value, rows) {
  return exactFields(value, memberNumberFields) &&
    [...memberNumberFields].filter(field => field !== 'missingReasons')
      .every(field => natural(value[field])) &&
    value.records === rows && value.records === value.present + value.missing &&
    value.present === value.uniqueRows + value.duplicateRows &&
    value.duplicateGroups <= Math.floor(value.duplicateRows / 2) &&
    validMissingReasons(value.missingReasons, value.missing);
}

function validSourceSummaries(batch, rows) {
  if (sourceSummaryFields[batch.source].every(field => !Object.hasOwn(batch, field))) return true;
  if (batch.source === 'hq') return validMemberNumberStats(batch.memberNumberStats, rows);
  if (batch.source === 'shopify') return true;
  if (batch.source === 'line') {
    return naturalFields(batch.relationshipStats, relationshipFields) &&
      naturalFields(batch.bindingStats, bindingFields) &&
      Object.values(batch.relationshipStats).reduce((sum, count) => sum + count, 0) === rows &&
      Object.values(batch.bindingStats).reduce((sum, count) => sum + count, 0) === rows;
  }
  if (!naturalFields(batch.lifecycleStats, lifecycleFields) ||
      !naturalFields(batch.relationStats, relationFields)) return false;
  return Object.values(batch.lifecycleStats).reduce((sum, count) => sum + count, 0) === rows &&
    batch.relationStats.records === rows &&
    batch.relationStats.multiPetMembers <= rows &&
    batch.relationStats.recordsWithBothLedgers <= rows;
}

function normalizeBatch(batch, receipt) {
  if (!plainObject(batch) || !systemByName.has(batch.source)) return null;
  if (!validBatchFields(batch, sourceSummaryFields[batch.source]) ||
      !text(batch.revision) || batch.revision !== receipt.sourceRevisions[batch.source] ||
      !natural(batch.capturedAt) || batch.capturedAt < receipt.capturedFrom ||
      batch.capturedAt > receipt.capturedThrough || !Array.isArray(batch.records)) return null;

  const system = systemByName.get(batch.source);
  const records = [];
  const seen = new Set();
  let missing = 0;
  for (const record of batch.records) {
    if (!exactFields(record, recordFields) || record.source !== batch.source ||
        !digest(record.recordKey) || seen.has(record.recordKey) ||
        identityFields.some(field => record[field] !== null && !digest(record[field]))) return null;
    seen.add(record.recordKey);
    missing += Number(record[system.field] === null);
    records.push({ ...record });
  }
  if (!validMissingReasons(batch.missingReasons, missing) ||
      !validSourceSummaries(batch, records.length)) return null;
  return records;
}

export function assembleAnonymousIdentitySnapshot(batches, receipt) {
  if (!Array.isArray(batches) || batches.length !== systems.length || !validReceipt(receipt))
    return null;

  const bySource = new Map();
  for (const batch of batches) {
    if (!plainObject(batch) || bySource.has(batch.source)) return null;
    const records = normalizeBatch(batch, receipt);
    if (!records) return null;
    bySource.set(batch.source, records);
  }
  if (systems.some(system => !bySource.has(system.name))) return null;

  return {
    complete: true,
    errorFree: true,
    anonymous: true,
    asOf: receipt.capturedThrough,
    sourceRevisions: { ...receipt.sourceRevisions },
    records: systems.flatMap(system => bySource.get(system.name)),
  };
}
