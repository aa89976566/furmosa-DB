
import { prepareAnonymousIdentityBatch } from './identity-extractor-contract.mjs';

// LINE-specific, offline adapter. Relationship state is audit evidence only;
// it is never promoted into proof that the current holder is verified.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const snapshotFields = new Set([
  'anonymous', 'errorFree', 'access', 'channelScopeKey', 'revisionReceipt',
  'pagination', 'records',
]);
const receiptFields = new Set([
  'revisionKey', 'channelScopeKey', 'status', 'capturedAt', 'recordCount',
]);
const paginationFields = new Set([
  'mode', 'pages', 'terminal', 'truncated', 'repeatedCursor',
]);
const recordFields = new Set([
  'recordKey', 'channelScopeKey', 'subjectState', 'lineSubjectKey',
  'relationshipState', 'bindingState', 'bindingGeneration', 'links',
]);
const missingReasonByState = {
  source_null: 'source_null',
  field_absent: 'source_field_absent',
  not_retained: 'not_retained',
  not_applicable: 'not_applicable',
};
const relationshipStates = new Set(['friend', 'blocked', 'unfollowed', 'deleted', 'unknown']);
const bindingStates = new Set(['current', 'revoked', 'never_bound']);

function validReceipt(receipt, channelScopeKey, rows) {
  return exactFields(receipt, receiptFields) &&
    digest(receipt.revisionKey) && receipt.channelScopeKey === channelScopeKey &&
    receipt.status === 'completed' && natural(receipt.capturedAt) &&
    natural(receipt.recordCount) && receipt.recordCount === rows;
}

function validPagination(pagination) {
  return exactFields(pagination, paginationFields) &&
    (pagination.mode === 'single' || pagination.mode === 'cursor') &&
    positive(pagination.pages) && pagination.terminal === true &&
    pagination.truncated === false && pagination.repeatedCursor === false;
}

function subjectValue(state, value) {
  if (state === 'present') return digest(value) ? { stableKey: value, missingReason: null } : null;
  const missingReason = missingReasonByState[state];
  return missingReason && value === null ? { stableKey: null, missingReason } : null;
}

function validBinding(record, subject) {
  if (!bindingStates.has(record.bindingState) || !natural(record.bindingGeneration)) return false;
  if (record.bindingState === 'never_bound')
    return record.bindingGeneration === 0 && Object.keys(record.links).length === 0;
  if (!positive(record.bindingGeneration)) return false;
  if (record.bindingState === 'revoked') return Object.keys(record.links).length === 0;
  return subject.stableKey !== null && record.relationshipState !== 'deleted';
}

function validRelationship(record, subject) {
  if (!relationshipStates.has(record.relationshipState)) return false;
  if (subject.stableKey === null &&
      record.relationshipState !== 'deleted' && record.relationshipState !== 'unknown') return false;
  return record.relationshipState !== 'deleted' || record.bindingState !== 'current';
}

function adaptRecord(record, channelScopeKey) {
  if (!exactFields(record, recordFields) || !digest(record.recordKey) ||
      record.channelScopeKey !== channelScopeKey || !plainObject(record.links)) return null;
  const subject = subjectValue(record.subjectState, record.lineSubjectKey);
  if (!subject || !validRelationship(record, subject) || !validBinding(record, subject)) return null;
  return {
    prepared: {
      recordKey: record.recordKey,
      stableKey: subject.stableKey,
      missingReason: subject.missingReason,
      links: { ...record.links },
    },
    relationshipState: record.relationshipState,
    bindingState: record.bindingState,
  };
}

function relationshipStats(records) {
  const result = { friend: 0, blocked: 0, unfollowed: 0, deleted: 0, unknown: 0 };
  for (const record of records) result[record.relationshipState]++;
  return result;
}

function bindingStats(records) {
  const result = { current: 0, revoked: 0, neverBound: 0 };
  for (const record of records)
    result[record.bindingState === 'never_bound' ? 'neverBound' : record.bindingState]++;
  return result;
}

export function prepareLineIdentitySnapshot(snapshot) {
  if (!exactFields(snapshot, snapshotFields) || snapshot.anonymous !== true ||
      snapshot.errorFree !== true || snapshot.access !== 'granted' ||
      !digest(snapshot.channelScopeKey) || !Array.isArray(snapshot.records) ||
      !validReceipt(snapshot.revisionReceipt, snapshot.channelScopeKey, snapshot.records.length) ||
      !validPagination(snapshot.pagination)) return null;

  const adapted = [];
  for (const record of snapshot.records) {
    const value = adaptRecord(record, snapshot.channelScopeKey);
    if (!value) return null;
    adapted.push(value);
  }

  const prepared = prepareAnonymousIdentityBatch({
    source: 'line',
    complete: true,
    errorFree: true,
    anonymous: true,
    access: 'granted',
    revision: snapshot.revisionReceipt.revisionKey,
    capturedAt: snapshot.revisionReceipt.capturedAt,
    pagination: {
      mode: snapshot.pagination.mode,
      pages: snapshot.pagination.pages,
      rows: adapted.length,
      terminal: snapshot.pagination.terminal,
      truncated: snapshot.pagination.truncated,
      repeatedCursor: snapshot.pagination.repeatedCursor,
    },
    records: adapted.map(record => record.prepared),
  });
  if (!prepared) return null;
  return {
    ...prepared,
    relationshipStats: relationshipStats(adapted),
    bindingStats: bindingStats(adapted),
  };
}
