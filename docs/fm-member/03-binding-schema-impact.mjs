const REQUIRED_PROVIDERS = Object.freeze(['shopify', 'line', 'refill']);
const REQUIRED_PROOF_BINDINGS = Object.freeze(['member', 'provider', 'scope', 'subject', 'generation']);
const REQUIRED_APPROVALS = Object.freeze(['data-owner', 'security', 'oms']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const allTrue = (object, fields) => isObject(object) && fields.every(field => object[field] === true);
const hasEvery = (values, required) => Array.isArray(values) && required.every(value => values.includes(value));

function identityScopeIsUnique(mapping) {
  if (!isObject(mapping) || !nonEmptyString(mapping.primaryMemberKey) ||
      !Array.isArray(mapping.externalIdentities)) return false;

  const identities = mapping.externalIdentities;
  if (identities.length !== REQUIRED_PROVIDERS.length) return false;
  const providers = identities.map(identity => identity?.provider);
  if (!hasEvery(providers, REQUIRED_PROVIDERS) || new Set(providers).size !== providers.length) return false;

  return identities.every(identity =>
    isObject(identity) && nonEmptyString(identity.identifier) &&
    Array.isArray(identity.scope) && identity.scope.length > 0 && identity.scope.every(nonEmptyString) &&
    identity.uniqueness === 'provider-scope-identifier');
}

function verificationIsComplete(verification) {
  const methods = verification?.approvedMethods;
  return isObject(verification) && verification.requiredBeforeLink === true &&
    Array.isArray(methods) && methods.length === 2 &&
    hasEvery(methods, ['shopify-email', 'line-official-account']) &&
    hasEvery(verification.proofBoundTo, REQUIRED_PROOF_BINDINGS) &&
    verification.proofExpires === true;
}

export function assessBindingSchemaProposal(proposal) {
  if (!isObject(proposal)) {
    return Object.freeze({
      decision: 'blocked',
      blockers: Object.freeze(['INVALID_PROPOSAL']),
      schemaMutationAuthorized: false,
    });
  }

  const blockers = [];
  const state = proposal.changeState;
  if (!isObject(state) || state.proposalOnly !== true || state.schemaChanged !== false ||
      state.migrationCreated !== false || state.productionTouched !== false) {
    blockers.push('CHANGE_ALREADY_EXECUTED');
  }

  if (!identityScopeIsUnique(proposal.mapping)) blockers.push('IDENTITY_SCOPE_NOT_UNIQUE');
  if (!isObject(proposal.mapping) ||
      proposal.mapping.usesPhoneMemberNumberOrNameAsClaimKey !== false ||
      proposal.mapping.autoMerge !== false) blockers.push('UNSAFE_MATCH_OR_MERGE');
  if (!verificationIsComplete(proposal.verification)) blockers.push('VERIFICATION_INCOMPLETE');
  if (!allTrue(proposal.lifecycle, [
    'generationMonotonic', 'revokeEvent', 'replaceEvent', 'oldGenerationDenied', 'idempotencyKeyRequired',
  ])) blockers.push('LIFECYCLE_INCOMPLETE');
  if (!allTrue(proposal.audit, [
    'appendOnly', 'actorRecorded', 'beforeAfterGenerationRecorded', 'rawPiiExcluded',
  ])) blockers.push('AUDIT_INCOMPLETE');
  if (!allTrue(proposal.recovery, [
    'durableCheckpoint', 'rollbackPointer', 'staleCheckpointRejected',
  ])) blockers.push('RECOVERY_INCOMPLETE');
  if (!allTrue(proposal.rights, [
    'stayWithMember', 'orderAttributionSeparate', 'noAutomaticTransfer',
  ])) blockers.push('RIGHTS_PRESERVATION_INCOMPLETE');
  if (!hasEvery(proposal.approvals, REQUIRED_APPROVALS)) blockers.push('APPROVALS_INCOMPLETE');

  const frozenBlockers = Object.freeze(blockers);
  return Object.freeze({
    decision: blockers.length === 0 ? 'ready-for-human-schema-review' : 'blocked',
    blockers: frozenBlockers,
    schemaMutationAuthorized: false,
  });
}
