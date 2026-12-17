import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const RECEIPT_URL = new URL('./04-unified-enrollment-coverage-receipt.json', import.meta.url);
const REQUIRED_CASES = [
  'new-member',
  'website-existing',
  'refill-existing',
  'guest',
  'duplicate-login',
  'interrupted-resume',
  'account-conflict',
];
const EXPECTED_CASE_STATUS = {
  'new-member': 'partial',
  'website-existing': 'blocked',
  'refill-existing': 'partial',
  guest: 'partial',
  'duplicate-login': 'blocked',
  'interrupted-resume': 'partial',
  'account-conflict': 'blocked',
};
const REQUIRED_COMPLIANCE = ['marketing-consent', 'privacy-notice', 'deletion-request'];

async function loadReceipt() {
  return JSON.parse(await readFile(RECEIPT_URL, 'utf8'));
}

test('receipt 固定在已核對的主線 SHA 且不授權發布或正式資料操作', async () => {
  const receipt = await loadReceipt();

  assert.equal(receipt.evidenceBase.mainSha, '4a640f3683318efe54b81b9e9add3307e47d1e9f');
  assert.deepEqual(receipt.scope, {
    assessmentMode: 'repository-source-only',
    syntheticOnly: true,
    productionRead: false,
    productionTouched: false,
    releaseAuthorized: false,
  });
  assert.equal(receipt.decision, 'blocked');
});

test('七類入會情境必須各一次並保留真實 partial 或 blocked 判定', async () => {
  const receipt = await loadReceipt();
  const kinds = receipt.scenarios.map(item => item.kind);

  assert.equal(kinds.length, REQUIRED_CASES.length);
  assert.equal(new Set(kinds).size, REQUIRED_CASES.length);
  assert.deepEqual([...kinds].sort(), [...REQUIRED_CASES].sort());
  assert.deepEqual(
    Object.fromEntries(receipt.scenarios.map(item => [item.kind, item.status])),
    EXPECTED_CASE_STATUS,
  );
});

test('每個情境都有主線來源與阻塞碼，不能用 pending 分支冒充主線證據', async () => {
  const receipt = await loadReceipt();

  for (const scenario of receipt.scenarios) {
    assert.ok(Array.isArray(scenario.evidence) && scenario.evidence.length > 0);
    assert.ok(Array.isArray(scenario.blockerCodes) && scenario.blockerCodes.length > 0);
    for (const evidence of scenario.evidence) {
      assert.equal(evidence.evidenceClass, 'latest-main');
      assert.match(evidence.source, /^(app|components|lib)\//);
      assert.ok(evidence.observation.length > 0);
    }
  }

  assert.equal(receipt.evidenceBase.pendingBranch.countsTowardMain, false);
  assert.equal(receipt.evidenceBase.pendingBranch.relationship, 'diverged');
  assert.equal(receipt.evidenceBase.pendingBranch.pullRequest, null);
});

test('三項合規能力都必須明確 blocked，不能由未搜尋到證據推定已完成', async () => {
  const receipt = await loadReceipt();
  const keys = receipt.compliance.map(item => item.kind);

  assert.deepEqual([...keys].sort(), [...REQUIRED_COMPLIANCE].sort());
  for (const item of receipt.compliance) {
    assert.equal(item.status, 'blocked');
    assert.equal(item.searchResult, 'no-latest-main-implementation-evidence');
    assert.ok(item.blockerCode.length > 0);
  }
});

test('主線 fail-open 風險必須逐項列出並要求衝突時停止寫入', async () => {
  const receipt = await loadReceipt();
  const codes = receipt.unsafeFindings.map(item => item.code);

  assert.deepEqual(codes, [
    'WEAK_IDENTIFIER_CLAIM',
    'CONFLICT_AUTO_UNLINK',
    'DUPLICATE_IDENTITY_FIRST_MATCH',
    'EXISTING_RECORD_OVERWRITE',
  ]);
  for (const finding of receipt.unsafeFindings) {
    assert.equal(finding.severity, 'high');
    assert.equal(finding.requiredBehavior, 'stop-mutation-and-require-verified-owner-review');
    assert.match(finding.source, /^lib\/line\//);
  }
});

test('receipt 自身不得宣稱自動合併、解除綁定或完成上線', async () => {
  const receipt = await loadReceipt();

  assert.deepEqual(receipt.guards, {
    autoMerge: false,
    autoUnlink: false,
    autoRebind: false,
    productionVerificationClaimed: false,
    claudeDoubleReviewComplete: false,
  });
  assert.equal(receipt.review.claudeStatus, 'CLAUDE_BLOCKED');
  assert.equal(
    receipt.review.briefingSha256,
    '415d16c5a48e8e57abcc9a42a5f3ce4cc4282d9431cb7b5058cb2d128efbd186',
  );
});
