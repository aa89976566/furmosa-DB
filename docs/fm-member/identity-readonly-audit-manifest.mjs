// Offline readiness boundary for the four identity audit sources. It validates
// access evidence only; it never reads source data or proposes identity merges.
const sourceOrder = ['hq', 'shopify', 'line', 'refill'];
const sources = new Set(sourceOrder);
const entryFields = new Set([
  'source', 'status', 'anonymousOnly', 'writesDisabled', 'autoMergeDisabled',
  'authorizationDigest', 'revisionDigest', 'blockedReason',
]);
const blockedReasons = new Set([
  'permission_missing', 'source_contract_unverified', 'approved_export_missing',
]);

const plainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = value => plainObject(value) &&
  Object.keys(value).every(key => entryFields.has(key)) &&
  [...entryFields].every(key => Object.hasOwn(value, key));
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function normalizeEntry(entry) {
  if (!exactFields(entry) || !sources.has(entry.source) ||
      entry.anonymousOnly !== true || entry.writesDisabled !== true ||
      entry.autoMergeDisabled !== true) return null;

  if (entry.status === 'read_only') {
    if (!digest(entry.authorizationDigest) || !digest(entry.revisionDigest) ||
        entry.blockedReason !== null) return null;
  } else if (entry.status === 'unavailable') {
    if (entry.authorizationDigest !== null || entry.revisionDigest !== null ||
        !blockedReasons.has(entry.blockedReason)) return null;
  } else {
    return null;
  }

  return {
    source: entry.source,
    status: entry.status,
    authorizationDigest: entry.authorizationDigest,
    revisionDigest: entry.revisionDigest,
    blockedReason: entry.blockedReason,
  };
}

export function createIdentityReadOnlyAuditManifest(entries) {
  if (!Array.isArray(entries) || entries.length !== sourceOrder.length) return null;

  const bySource = new Map();
  for (const entry of entries) {
    const normalized = normalizeEntry(entry);
    if (!normalized || bySource.has(normalized.source)) return null;
    bySource.set(normalized.source, normalized);
  }
  if (sourceOrder.some(source => !bySource.has(source))) return null;

  const normalizedSources = sourceOrder.map(source => bySource.get(source));
  return {
    ready: normalizedSources.every(source => source.status === 'read_only'),
    readOnly: true,
    anonymousOnly: true,
    writesDisabled: true,
    autoMergeDisabled: true,
    sources: normalizedSources,
  };
}
