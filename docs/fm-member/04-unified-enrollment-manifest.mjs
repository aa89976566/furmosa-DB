const REQUIRED_CASES = Object.freeze([
  'new-member',
  'website-existing',
  'refill-existing',
  'guest',
  'duplicate-login',
  'interrupted-resume',
  'account-conflict',
]);
const SAFE_CLAIM_KEYS = Object.freeze(['shopify-email', 'line-official-account']);
const MANIFEST_FIELDS = new Set(['cases', 'syntheticOnly', 'productionTouched', 'releaseAuthorized']);
const CASE_FIELDS = new Set([
  'kind', 'claimKeys', 'verifiedBeforeHistory', 'autoMerge',
  'continuation', 'membership', 'conflict', 'privacy',
]);
const CONTINUATION_FIELDS = new Set([
  'safeRelativeTargetOnly', 'boundToVerificationProof', 'expires', 'idempotencyKeyRequired',
]);
const MEMBERSHIP_FIELDS = new Set(['duplicateCreationDenied', 'duplicatePopupDenied']);
const CONFLICT_FIELDS = new Set(['stopsMutation', 'manualReviewRequired']);
const PRIVACY_FIELDS = new Set([
  'noticePresented', 'deletionRequestRoutePresent',
  'marketingConsentSeparate', 'marketingConsentRevocable',
]);

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exactFields = (value, fields) => object(value) &&
  Object.keys(value).length === fields.size && Object.keys(value).every(key => fields.has(key));
const allTrue = (value, fields) => exactFields(value, fields) &&
  [...fields].every(field => value[field] === true);
const allBoolean = (value, fields) => exactFields(value, fields) &&
  [...fields].every(field => typeof value[field] === 'boolean');

function result(decision, blockers) {
  return Object.freeze({
    decision,
    blockers: Object.freeze([...blockers]),
    releaseAuthorized: false,
  });
}

function validCaseShape(value) {
  return exactFields(value, CASE_FIELDS) && typeof value.kind === 'string' &&
    Array.isArray(value.claimKeys) && value.claimKeys.every(key => typeof key === 'string') &&
    typeof value.verifiedBeforeHistory === 'boolean' && typeof value.autoMerge === 'boolean' &&
    allBoolean(value.continuation, CONTINUATION_FIELDS) &&
    allBoolean(value.membership, MEMBERSHIP_FIELDS) &&
    allBoolean(value.conflict, CONFLICT_FIELDS) && allBoolean(value.privacy, PRIVACY_FIELDS);
}

export function assessUnifiedEnrollmentManifest(manifest) {
  if (!exactFields(manifest, MANIFEST_FIELDS) || !Array.isArray(manifest.cases) ||
      !manifest.cases.every(validCaseShape)) return result('blocked', ['INVALID_MANIFEST']);

  if (manifest.syntheticOnly !== true || manifest.productionTouched !== false ||
      manifest.releaseAuthorized !== false) return result('blocked', ['SCOPE_VIOLATION']);

  const blockers = [];
  const kinds = manifest.cases.map(item => item.kind);
  if (kinds.length !== REQUIRED_CASES.length || new Set(kinds).size !== REQUIRED_CASES.length ||
      !REQUIRED_CASES.every(kind => kinds.includes(kind))) blockers.push('CASE_COVERAGE_INCOMPLETE');

  const safeClaimSet = item => item.claimKeys.length === SAFE_CLAIM_KEYS.length &&
    new Set(item.claimKeys).size === SAFE_CLAIM_KEYS.length &&
    SAFE_CLAIM_KEYS.every(key => item.claimKeys.includes(key));
  if (!manifest.cases.every(safeClaimSet)) blockers.push('UNSAFE_CLAIM_KEY');
  if (!manifest.cases.every(item => item.verifiedBeforeHistory === true))
    blockers.push('HISTORY_ACCESS_UNVERIFIED');
  if (!manifest.cases.every(item => item.autoMerge === false)) blockers.push('AUTO_MERGE_FORBIDDEN');

  const duplicate = manifest.cases.find(item => item.kind === 'duplicate-login');
  if (!duplicate || !allTrue(duplicate.membership, MEMBERSHIP_FIELDS))
    blockers.push('DUPLICATE_LOGIN_UNSAFE');

  const interrupted = manifest.cases.find(item => item.kind === 'interrupted-resume');
  if (!interrupted || !allTrue(interrupted.continuation, CONTINUATION_FIELDS))
    blockers.push('CONTINUATION_UNSAFE');

  const conflict = manifest.cases.find(item => item.kind === 'account-conflict');
  if (!conflict || !allTrue(conflict.conflict, CONFLICT_FIELDS))
    blockers.push('CONFLICT_HANDLING_UNSAFE');

  if (!manifest.cases.every(item => allTrue(item.privacy, PRIVACY_FIELDS)))
    blockers.push('PRIVACY_FLOW_INCOMPLETE');

  return result(
    blockers.length === 0 ? 'ready-for-human-implementation-review' : 'blocked',
    blockers,
  );
}
