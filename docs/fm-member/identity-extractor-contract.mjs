// Offline boundary for identity extractors. It accepts opaque digests only and
// deliberately does not read data, generate digests, or propose identity merges.
const authorityEntries = {
  hq: { field: 'hqMemberKey', authority: 'hq_customer_record' },
  shopify: { field: 'shopifyCustomerKey', authority: 'shopify_customer_id_scoped_to_shop' },
  line: { field: 'lineSubjectKey', authority: 'line_user_subject_scoped_to_channel' },
  refill: { field: 'refillMemberKey', authority: 'refill_member_record' },
};

export const IDENTITY_AUTHORITIES = Object.freeze(Object.fromEntries(
  Object.entries(authorityEntries).map(([source, value]) => [source, Object.freeze({ ...value })]),
));

const fields = Object.values(IDENTITY_AUTHORITIES).map(value => value.field);
const sources = new Set(Object.keys(IDENTITY_AUTHORITIES));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, allowed) => plainObject(value) &&
  Object.keys(value).every(key => allowed.has(key)) &&
  [...allowed].every(key => Object.hasOwn(value, key));
const batchFields = new Set([
  'source', 'complete', 'errorFree', 'anonymous', 'access', 'revision',
  'capturedAt', 'pagination', 'records',
]);
const paginationFields = new Set([
  'mode', 'pages', 'rows', 'terminal', 'truncated', 'repeatedCursor',
]);
const recordFields = new Set(['recordKey', 'stableKey', 'missingReason', 'links']);
const missingReasons = new Set([
  'source_null', 'source_field_absent', 'not_retained', 'not_applicable',
]);

function validPagination(value, rows) {
  return exactFields(value, paginationFields) &&
    (value.mode === 'single' || value.mode === 'cursor') &&
    positive(value.pages) && natural(value.rows) && value.rows === rows &&
    value.terminal === true && value.truncated === false &&
    value.repeatedCursor === false;
}

function validLinks(value, ownField) {
  if (!plainObject(value) || Object.hasOwn(value, ownField)) return false;
  return Object.entries(value).every(([field, linkedKey]) =>
    fields.includes(field) && (linkedKey === null || digest(linkedKey)));
}

function normalizeRecord(source, value) {
  if (!exactFields(value, recordFields) || !digest(value.recordKey)) return null;
  const ownField = IDENTITY_AUTHORITIES[source].field;
  const missing = value.stableKey === null;
  if (missing ? !missingReasons.has(value.missingReason) :
    (!digest(value.stableKey) || value.missingReason !== null)) return null;
  if (!validLinks(value.links, ownField)) return null;

  const normalized = {
    source,
    recordKey: value.recordKey,
    hqMemberKey: null,
    shopifyCustomerKey: null,
    lineSubjectKey: null,
    refillMemberKey: null,
  };
  normalized[ownField] = value.stableKey;
  for (const [field, linkedKey] of Object.entries(value.links))
    normalized[field] = linkedKey;
  return normalized;
}

export function prepareAnonymousIdentityBatch(batch) {
  if (!exactFields(batch, batchFields) || !sources.has(batch.source) ||
      batch.complete !== true || batch.errorFree !== true ||
      batch.anonymous !== true || batch.access !== 'granted' ||
      !text(batch.revision) || !natural(batch.capturedAt) ||
      !Array.isArray(batch.records) ||
      !validPagination(batch.pagination, batch.records.length)) return null;

  const records = [];
  const seen = new Set();
  const reasonCounts = {};
  for (const value of batch.records) {
    const normalized = normalizeRecord(batch.source, value);
    if (!normalized || seen.has(normalized.recordKey)) return null;
    seen.add(normalized.recordKey);
    records.push(normalized);
    if (value.stableKey === null)
      reasonCounts[value.missingReason] = (reasonCounts[value.missingReason] ?? 0) + 1;
  }

  return {
    source: batch.source,
    revision: batch.revision,
    capturedAt: batch.capturedAt,
    records,
    missingReasons: reasonCounts,
  };
}

