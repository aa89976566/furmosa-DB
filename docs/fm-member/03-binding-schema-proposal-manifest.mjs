import { assessBindingSchemaProposal } from './03-binding-schema-impact.mjs';

const REQUIRED_SOURCES = Object.freeze(['hq', 'shopify', 'line', 'refill']);
const ALLOWED_APPROVALS = Object.freeze(['data-owner', 'security', 'oms']);
const INPUT_FIELDS = new Set(['receipts', 'evaluatedAt', 'maxAgeSeconds', 'approvals']);
const RECEIPT_FIELDS = new Set([
  'source', 'scopeDigest', 'revisionDigest', 'capturedAt', 'rowCount',
  'complete', 'errorFree', 'anonymous', 'readOnly',
]);

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exactFields = (value, fields) => object(value) &&
  Object.keys(value).length === fields.size && Object.keys(value).every(key => fields.has(key));

function deepFreeze(value) {
  if (!object(value) && !Array.isArray(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function blocked(reason = 'SOURCE_EVIDENCE_INCOMPLETE') {
  return deepFreeze({
    evidence: {
      decision: 'blocked',
      blockers: [reason],
      sourceCount: 0,
      rowCount: 0,
    },
    proposal: null,
    assessment: {
      decision: 'blocked',
      blockers: [reason],
      schemaMutationAuthorized: false,
    },
  });
}

function validReceipt(receipt, evaluatedAt, maxAgeSeconds) {
  if (!exactFields(receipt, RECEIPT_FIELDS) || !REQUIRED_SOURCES.includes(receipt.source) ||
      !digest(receipt.scopeDigest) || !digest(receipt.revisionDigest) ||
      !natural(receipt.capturedAt) || !natural(receipt.rowCount) ||
      receipt.complete !== true || receipt.errorFree !== true ||
      receipt.anonymous !== true || receipt.readOnly !== true) return false;
  const age = evaluatedAt - receipt.capturedAt;
  return age >= 0 && age < maxAgeSeconds;
}

function proposal(approvals) {
  return {
    changeState: {
      proposalOnly: true,
      schemaChanged: false,
      migrationCreated: false,
      productionTouched: false,
    },
    mapping: {
      primaryMemberKey: 'opaque-hq-member-key',
      externalIdentities: [
        { provider: 'shopify', scope: ['shop'], identifier: 'customer', uniqueness: 'provider-scope-identifier' },
        { provider: 'line', scope: ['channel'], identifier: 'subject', uniqueness: 'provider-scope-identifier' },
        { provider: 'refill', scope: ['program'], identifier: 'member-key', uniqueness: 'provider-scope-identifier' },
      ],
      usesPhoneMemberNumberOrNameAsClaimKey: false,
      autoMerge: false,
    },
    verification: {
      requiredBeforeLink: true,
      approvedMethods: ['shopify-email', 'line-official-account'],
      proofBoundTo: ['member', 'provider', 'scope', 'subject', 'generation'],
      proofExpires: true,
    },
    lifecycle: {
      generationMonotonic: true,
      revokeEvent: true,
      replaceEvent: true,
      oldGenerationDenied: true,
      idempotencyKeyRequired: true,
    },
    audit: {
      appendOnly: true,
      actorRecorded: true,
      beforeAfterGenerationRecorded: true,
      rawPiiExcluded: true,
    },
    recovery: {
      durableCheckpoint: true,
      rollbackPointer: true,
      staleCheckpointRejected: true,
    },
    rights: {
      stayWithMember: true,
      orderAttributionSeparate: true,
      noAutomaticTransfer: true,
    },
    approvals: [...approvals],
  };
}

export function createBindingSchemaProposalManifest(input) {
  if (!exactFields(input, INPUT_FIELDS) || !Array.isArray(input.receipts) || !Array.isArray(input.approvals) ||
      !natural(input.evaluatedAt) || !positive(input.maxAgeSeconds)) return blocked('MANIFEST_INPUT_INVALID');

  if (new Set(input.approvals).size !== input.approvals.length ||
      !input.approvals.every(approval => typeof approval === 'string' && ALLOWED_APPROVALS.includes(approval)))
    return blocked('APPROVAL_EVIDENCE_INVALID');

  if (input.receipts.length !== REQUIRED_SOURCES.length) return blocked();

  const sources = input.receipts.map(receipt => receipt?.source);
  if (new Set(sources).size !== REQUIRED_SOURCES.length ||
      !REQUIRED_SOURCES.every(source => sources.includes(source)) ||
      !input.receipts.every(receipt => validReceipt(receipt, input.evaluatedAt, input.maxAgeSeconds)))
    return blocked();

  const rowCount = input.receipts.reduce((total, receipt) => total + receipt.rowCount, 0);
  if (!Number.isSafeInteger(rowCount)) return blocked();

  const value = proposal(input.approvals);
  return deepFreeze({
    evidence: {
      decision: 'accepted-anonymous-receipts',
      sourceCount: REQUIRED_SOURCES.length,
      rowCount,
    },
    proposal: value,
    assessment: assessBindingSchemaProposal(value),
  });
}
