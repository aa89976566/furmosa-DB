import { createBindingSchemaProposalManifest } from './03-binding-schema-proposal-manifest.mjs';
import { createProposalReceiptsFromSnapshot } from './03-snapshot-proposal-receipts.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const natural = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const inputFields = new Set(['snapshot', 'evidence', 'evaluatedAt', 'maxAgeSeconds']);
const exactFields = (value, fields) => object(value) &&
  Object.keys(value).length === fields.size && Object.keys(value).every(key => fields.has(key));

function invalidManifestInput() {
  return createBindingSchemaProposalManifest({
    receipts: null,
    evaluatedAt: 0,
    maxAgeSeconds: 0,
    approvals: [],
  });
}

export function createBindingProposalReviewFromSnapshot(input) {
  if (!exactFields(input, inputFields) || !object(input.snapshot) || !natural(input.snapshot.asOf) ||
      !natural(input.evaluatedAt) || !positive(input.maxAgeSeconds) ||
      input.evaluatedAt < input.snapshot.asOf) return invalidManifestInput();

  const receipts = createProposalReceiptsFromSnapshot(input?.snapshot, input?.evidence);

  return createBindingSchemaProposalManifest({
    receipts: receipts ?? [],
    evaluatedAt: input?.evaluatedAt,
    maxAgeSeconds: input?.maxAgeSeconds,
    approvals: [],
  });
}
