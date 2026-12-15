import { prepareAnonymousIdentityBatch } from './identity-extractor-contract.mjs';

// HQ-specific, offline adapter. Internal customer identity remains separate
// from display member numbers, which are reduced to anonymous risk counts.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const snapshotFields = new Set([
  'anonymous', 'errorFree', 'access', 'tenantScopeKey', 'revisionReceipt',
  'pagination', 'records',
]);
const receiptFields = new Set([
  'revisionKey', 'tenantScopeKey', 'status', 'capturedAt', 'recordCount',
]);
const paginationFields = new Set([
  'mode', 'pages', 'terminal', 'truncated', 'repeatedCursor',
]);
const recordFields = new Set([
  'recordKey', 'tenantScopeKey', 'stableState', 'customerStableKey',
  'memberNumberState', 'memberNumberKey', 'links',
]);
const missingReasonByState = {
  source_null: 'source_null',
  field_absent: 'source_field_absent',
  not_retained: 'not_retained',
  not_applicable: 'not_applicable',
};

function validReceipt(receipt, tenantScopeKey, rows) {
  return exactFields(receipt, receiptFields) &&
    digest(receipt.revisionKey) && receipt.tenantScopeKey === tenantScopeKey &&
    receipt.status === 'completed' && natural(receipt.capturedAt) &&
    natural(receipt.recordCount) && receipt.recordCount === rows;
}

function validPagination(pagination) {
  return exactFields(pagination, paginationFields) &&
    (pagination.mode === 'single' || pagination.mode === 'cursor') &&
    positive(pagination.pages) && pagination.terminal === true &&
    pagination.truncated === false && pagination.repeatedCursor === false;
}

function identityValue(state, value) {
  if (state === 'present') return digest(value) ? { stableKey: value, missingReason: null } : null;
  const missingReason = missingReasonByState[state];
  return missingReason && value === null ? { stableKey: null, missingReason } : null;
}

function adaptRecord(record, tenantScopeKey) {
  if (!exactFields(record, recordFields) || !digest(record.recordKey) ||
      record.tenantScopeKey !== tenantScopeKey || !plainObject(record.links)) return null;
  const stable = identityValue(record.stableState, record.customerStableKey);
  const memberNumber = identityValue(record.memberNumberState, record.memberNumberKey);
  if (!stable || !memberNumber) return null;
  return {
    prepared: {
      recordKey: record.recordKey,
      stableKey: stable.stableKey,
      missingReason: stable.missingReason,
      links: record.links,
    },
    memberNumber,
  };
}

function memberNumberStats(records) {
  const counts = new Map();
  const missingReasons = {};
  let present = 0;
  for (const record of records) {
    const value = record.memberNumber;
    if (value.stableKey === null) {
      missingReasons[value.missingReason] = (missingReasons[value.missingReason] ?? 0) + 1;
      continue;
    }
    present++;
    counts.set(value.stableKey, (counts.get(value.stableKey) ?? 0) + 1);
  }
  let uniqueRows = 0, duplicateRows = 0, duplicateGroups = 0;
  for (const count of counts.values()) {
    if (count === 1) uniqueRows++;
    else {
      duplicateRows += count;
      duplicateGroups++;
    }
  }
  return {
    records: records.length,
    present,
    missing: records.length - present,
    uniqueRows,
    duplicateRows,
    duplicateGroups,
    missingReasons,
  };
}

export function prepareHqIdentitySnapshot(snapshot) {
  if (!exactFields(snapshot, snapshotFields) || snapshot.anonymous !== true ||
      snapshot.errorFree !== true || snapshot.access !== 'granted' ||
      !digest(snapshot.tenantScopeKey) || !Array.isArray(snapshot.records) ||
      !validReceipt(snapshot.revisionReceipt, snapshot.tenantScopeKey, snapshot.records.length) ||
      !validPagination(snapshot.pagination)) return null;

  const adapted = [];
  for (const record of snapshot.records) {
    const value = adaptRecord(record, snapshot.tenantScopeKey);
    if (!value) return null;
    adapted.push(value);
  }

  const prepared = prepareAnonymousIdentityBatch({
    source: 'hq',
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
  return { ...prepared, memberNumberStats: memberNumberStats(adapted) };
}

