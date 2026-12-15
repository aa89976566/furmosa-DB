import { prepareAnonymousIdentityBatch } from './identity-extractor-contract.mjs';

// Shopify-specific, offline adapter. It accepts pre-digested read receipts and
// never derives an identity from email, phone, name, or order attributes.
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const snapshotFields = new Set([
  'anonymous', 'errorFree', 'access', 'shopScopeKey', 'revisionReceipt',
  'pagination', 'records',
]);
const receiptFields = new Set([
  'revisionKey', 'shopScopeKey', 'status', 'capturedAt', 'recordCount',
]);
const paginationFields = new Set([
  'mode', 'pages', 'terminal', 'truncated', 'repeatedCursor',
]);
const recordFields = new Set([
  'recordKey', 'shopScopeKey', 'customerState', 'customerKey', 'links',
]);
const missingReasonByState = {
  guest_checkout: 'not_applicable',
  field_absent: 'source_field_absent',
  source_null: 'source_null',
  not_retained: 'not_retained',
};

function validReceipt(receipt, shopScopeKey, rows) {
  return exactFields(receipt, receiptFields) &&
    digest(receipt.revisionKey) && receipt.shopScopeKey === shopScopeKey &&
    receipt.status === 'completed' && natural(receipt.capturedAt) &&
    natural(receipt.recordCount) && receipt.recordCount === rows;
}

function validPagination(pagination) {
  return exactFields(pagination, paginationFields) &&
    (pagination.mode === 'bulk' || pagination.mode === 'cursor') &&
    positive(pagination.pages) && pagination.terminal === true &&
    pagination.truncated === false && pagination.repeatedCursor === false;
}

function adaptRecord(record, shopScopeKey) {
  if (!exactFields(record, recordFields) || !digest(record.recordKey) ||
      record.shopScopeKey !== shopScopeKey || !plainObject(record.links)) return null;

  if (record.customerState === 'registered') {
    if (!digest(record.customerKey)) return null;
    return {
      recordKey: record.recordKey,
      stableKey: record.customerKey,
      missingReason: null,
      links: record.links,
    };
  }

  const missingReason = missingReasonByState[record.customerState];
  if (!missingReason || record.customerKey !== null) return null;
  return {
    recordKey: record.recordKey,
    stableKey: null,
    missingReason,
    links: record.links,
  };
}

export function prepareShopifyIdentitySnapshot(snapshot) {
  if (!exactFields(snapshot, snapshotFields) || snapshot.anonymous !== true ||
      snapshot.errorFree !== true || snapshot.access !== 'granted' ||
      !digest(snapshot.shopScopeKey) || !Array.isArray(snapshot.records) ||
      !validReceipt(snapshot.revisionReceipt, snapshot.shopScopeKey, snapshot.records.length) ||
      !validPagination(snapshot.pagination)) return null;

  const records = [];
  for (const record of snapshot.records) {
    const adapted = adaptRecord(record, snapshot.shopScopeKey);
    if (!adapted) return null;
    records.push(adapted);
  }

  return prepareAnonymousIdentityBatch({
    source: 'shopify',
    complete: true,
    errorFree: true,
    anonymous: true,
    access: 'granted',
    revision: snapshot.revisionReceipt.revisionKey,
    capturedAt: snapshot.revisionReceipt.capturedAt,
    pagination: {
      mode: snapshot.pagination.mode === 'bulk' ? 'single' : 'cursor',
      pages: snapshot.pagination.pages,
      rows: records.length,
      terminal: snapshot.pagination.terminal,
      truncated: snapshot.pagination.truncated,
      repeatedCursor: snapshot.pagination.repeatedCursor,
    },
    records,
  });
}

