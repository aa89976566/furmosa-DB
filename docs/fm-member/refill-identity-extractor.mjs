import { prepareAnonymousIdentityBatch } from './identity-extractor-contract.mjs';

// Refill-program adapter for already anonymized, read-only snapshots. Store,
// pet, activity and ledger relations are counted only; none is identity proof.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const snapshotFields = new Set([
  'anonymous', 'errorFree', 'access', 'programScopeKey', 'revisionReceipt',
  'pagination', 'records',
]);
const receiptFields = new Set([
  'revisionKey', 'programScopeKey', 'status', 'capturedAt', 'recordCount',
]);
const paginationFields = new Set([
  'mode', 'pages', 'terminal', 'truncated', 'repeatedCursor',
]);
const recordFields = new Set([
  'recordKey', 'programScopeKey', 'memberState', 'refillMemberKey',
  'lifecycleState', 'links', 'relations',
]);
const relationFields = new Set([
  'originalStoreKeys', 'petKeys', 'activityKeys', 'shoppingLedgerKeys',
  'refillLedgerKeys',
]);
const missingReasonByState = {
  source_null: 'source_null',
  field_absent: 'source_field_absent',
  not_retained: 'not_retained',
  not_applicable: 'not_applicable',
};
const lifecycleStates = new Set(['active', 'closed', 'review_required', 'unknown']);

function validReceipt(receipt, programScopeKey, rows) {
  return exactFields(receipt, receiptFields) &&
    digest(receipt.revisionKey) && receipt.programScopeKey === programScopeKey &&
    receipt.status === 'completed' && natural(receipt.capturedAt) &&
    natural(receipt.recordCount) && receipt.recordCount === rows;
}

function validPagination(pagination) {
  return exactFields(pagination, paginationFields) &&
    (pagination.mode === 'single' || pagination.mode === 'cursor') &&
    positive(pagination.pages) && pagination.terminal === true &&
    pagination.truncated === false && pagination.repeatedCursor === false;
}

function memberValue(state, value) {
  if (state === 'present') return digest(value) ? { stableKey: value, missingReason: null } : null;
  const missingReason = missingReasonByState[state];
  return missingReason && value === null ? { stableKey: null, missingReason } : null;
}

function validRelations(value) {
  if (!exactFields(value, relationFields)) return false;
  return Object.values(value).every(values => Array.isArray(values) &&
    values.every(digest) && new Set(values).size === values.length);
}

function emptyRelations(value) {
  return Object.values(value).every(values => values.length === 0);
}

function adaptRecord(record, programScopeKey) {
  if (!exactFields(record, recordFields) || !digest(record.recordKey) ||
      record.programScopeKey !== programScopeKey || !plainObject(record.links) ||
      !lifecycleStates.has(record.lifecycleState) || !validRelations(record.relations)) return null;
  const member = memberValue(record.memberState, record.refillMemberKey);
  if (!member) return null;
  if (member.stableKey === null &&
      (Object.keys(record.links).length > 0 || !emptyRelations(record.relations))) return null;
  if (record.lifecycleState === 'active' && member.stableKey === null) return null;
  if (record.lifecycleState !== 'active' && Object.keys(record.links).length > 0) return null;
  return {
    prepared: {
      recordKey: record.recordKey,
      stableKey: member.stableKey,
      missingReason: member.missingReason,
      links: { ...record.links },
    },
    lifecycleState: record.lifecycleState,
    relationCounts: Object.fromEntries(
      Object.entries(record.relations).map(([field, values]) => [field, values.length]),
    ),
  };
}

function lifecycleStats(records) {
  const result = { active: 0, closed: 0, reviewRequired: 0, unknown: 0 };
  for (const record of records)
    result[record.lifecycleState === 'review_required' ? 'reviewRequired' : record.lifecycleState]++;
  return result;
}

function relationStats(records) {
  const result = {
    records: records.length,
    originalStoreLinks: 0,
    petLinks: 0,
    multiPetMembers: 0,
    activityLinks: 0,
    shoppingLedgerLinks: 0,
    refillLedgerLinks: 0,
    recordsWithBothLedgers: 0,
  };
  for (const record of records) {
    const counts = record.relationCounts;
    result.originalStoreLinks += counts.originalStoreKeys;
    result.petLinks += counts.petKeys;
    result.multiPetMembers += Number(counts.petKeys > 1);
    result.activityLinks += counts.activityKeys;
    result.shoppingLedgerLinks += counts.shoppingLedgerKeys;
    result.refillLedgerLinks += counts.refillLedgerKeys;
    result.recordsWithBothLedgers += Number(
      counts.shoppingLedgerKeys > 0 && counts.refillLedgerKeys > 0,
    );
  }
  return result;
}

export function prepareRefillIdentitySnapshot(snapshot) {
  if (!exactFields(snapshot, snapshotFields) || snapshot.anonymous !== true ||
      snapshot.errorFree !== true || snapshot.access !== 'granted' ||
      !digest(snapshot.programScopeKey) || !Array.isArray(snapshot.records) ||
      !validReceipt(snapshot.revisionReceipt, snapshot.programScopeKey, snapshot.records.length) ||
      !validPagination(snapshot.pagination)) return null;

  const adapted = [];
  for (const record of snapshot.records) {
    const value = adaptRecord(record, snapshot.programScopeKey);
    if (!value) return null;
    adapted.push(value);
  }

  const prepared = prepareAnonymousIdentityBatch({
    source: 'refill',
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
    lifecycleStats: lifecycleStats(adapted),
    relationStats: relationStats(adapted),
  };
}

