const requiredCategories = Object.freeze([
  'identity', 'ownership', 'orders', 'refunds', 'replay', 'recovery', 'mobile', 'rollback',
]);
const evidenceStates = new Set(['passed', 'failed', 'unverified']);
const approvalStates = new Set(['approved', 'pending_approval']);
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value;
const natural = value => Number.isSafeInteger(value) && value >= 0;

function safeManifest(input) {
  return input && typeof input === 'object' && !Array.isArray(input) &&
    input.schemaVersion === 1 && input.phase === 'private-preview' && sha(input.commit) &&
    input.syntheticOnly === true && input.realSubjectsUsed === false &&
    input.productionWrites === false && Array.isArray(input.suites) &&
    Array.isArray(input.evidence) && Array.isArray(input.approvals) &&
    input.preview?.state === 'READY' && input.preview?.target === 'preview' &&
    input.preview?.productionDatabase === false && input.rollback &&
    typeof input.rollback === 'object';
}

function validSuite(value) {
  return value && text(value.name) && sha(value.commit) &&
    natural(value.passed) && natural(value.failed) && natural(value.skipped) &&
    value.passed > 0;
}

function validEvidence(value) {
  return value && text(value.id) && requiredCategories.includes(value.category) &&
    evidenceStates.has(value.status);
}

function validApproval(value) {
  return value && text(value.id) && approvalStates.has(value.status);
}

function counts(manifest) {
  const result = { passed: 0, failed: 0, unverified: 0, pendingApproval: 0 };
  for (const item of manifest?.evidence ?? []) {
    if (item?.status === 'passed') result.passed++;
    if (item?.status === 'failed') result.failed++;
    if (item?.status === 'unverified') result.unverified++;
  }
  for (const item of manifest?.approvals ?? [])
    if (item?.status === 'pending_approval') result.pendingApproval++;
  return Object.freeze(result);
}

export function evaluateMemberReleaseGate(input) {
  const blockers = new Set();
  if (!safeManifest(input)) blockers.add('MANIFEST_INVALID');
  const manifest = safeManifest(input) ? input : {
    suites: [], evidence: [], approvals: [], rollback: {},
  };

  if (!manifest.suites.every(validSuite)) blockers.add('MANIFEST_INVALID');
  if (manifest.suites.some(item => item.failed > 0)) blockers.add('TEST_FAILURE');
  if (manifest.suites.some(item => item.skipped > 0)) blockers.add('TEST_SKIPPED');
  if (!manifest.evidence.every(validEvidence) || !manifest.approvals.every(validApproval))
    blockers.add('MANIFEST_INVALID');

  const ids = new Set();
  for (const item of manifest.evidence) {
    if (ids.has(item.id)) blockers.add('EVIDENCE_DUPLICATE');
    ids.add(item.id);
    if (item.status === 'failed') blockers.add('EVIDENCE_FAILED');
    if (item.status === 'unverified') blockers.add('EVIDENCE_UNVERIFIED');
  }
  const approvalIds = new Set();
  for (const item of manifest.approvals) {
    if (approvalIds.has(item.id)) blockers.add('APPROVAL_DUPLICATE');
    approvalIds.add(item.id);
  }
  for (const category of requiredCategories) {
    const categoryEvidence = manifest.evidence.filter(item => item.category === category);
    if (!categoryEvidence.length || !categoryEvidence.some(item => item.status === 'passed'))
      blockers.add('CATEGORY_MISSING');
  }

  const rollback = manifest.rollback ?? {};
  if (rollback.schemaChanged !== false || rollback.migrationCreated !== false ||
      rollback.productionTouched !== false || !Array.isArray(rollback.paths) ||
      rollback.paths.length === 0 || !rollback.paths.every(text))
    blockers.add('ROLLBACK_INCOMPLETE');

  const summary = counts(manifest);
  const privatePreviewReady = blockers.size === 0;
  return Object.freeze({
    decision: privatePreviewReady ? 'private-preview-ready' : 'blocked',
    privatePreviewReady,
    productionAllowed: false,
    counts: summary,
    categories: Object.freeze(requiredCategories.map(category => Object.freeze({
      category,
      status: manifest.evidence.some(item => item.category === category && item.status === 'failed')
        ? 'failed'
        : manifest.evidence.some(item => item.category === category && item.status === 'unverified')
          ? 'unverified'
          : manifest.evidence.some(item => item.category === category && item.status === 'passed')
            ? 'passed' : 'missing',
    }))),
    blockers: Object.freeze([...blockers].sort()),
  });
}
