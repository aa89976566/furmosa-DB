import assert from 'node:assert/strict';
import test from 'node:test';

import { assessUnifiedEnrollmentManifest } from './04-unified-enrollment-manifest.mjs';

const CASES = [
  'new-member',
  'website-existing',
  'refill-existing',
  'guest',
  'duplicate-login',
  'interrupted-resume',
  'account-conflict',
];

function safeCase(kind) {
  return {
    kind,
    claimKeys: ['shopify-email', 'line-official-account'],
    verifiedBeforeHistory: true,
    autoMerge: false,
    continuation: {
      safeRelativeTargetOnly: true,
      boundToVerificationProof: true,
      expires: true,
      idempotencyKeyRequired: true,
    },
    membership: {
      duplicateCreationDenied: true,
      duplicatePopupDenied: true,
    },
    conflict: {
      stopsMutation: true,
      manualReviewRequired: true,
    },
    privacy: {
      noticePresented: true,
      deletionRequestRoutePresent: true,
      marketingConsentSeparate: true,
      marketingConsentRevocable: true,
    },
  };
}

function safeManifest() {
  return {
    cases: CASES.map(safeCase),
    syntheticOnly: true,
    productionTouched: false,
    releaseAuthorized: false,
  };
}

test('七種必要案例各一次且安全條件完整時，只能進人工實作審查', () => {
  assert.deepEqual(assessUnifiedEnrollmentManifest(safeManifest()), {
    decision: 'ready-for-human-implementation-review',
    blockers: [],
    releaseAuthorized: false,
  });
});

test('漏掉、重複或加入未知案例時必須阻擋', () => {
  const missing = safeManifest();
  missing.cases.pop();
  assert.ok(assessUnifiedEnrollmentManifest(missing).blockers.includes('CASE_COVERAGE_INCOMPLETE'));

  const duplicate = safeManifest();
  duplicate.cases[6] = safeCase('new-member');
  assert.ok(assessUnifiedEnrollmentManifest(duplicate).blockers.includes('CASE_COVERAGE_INCOMPLETE'));

  const unknown = safeManifest();
  unknown.cases[0] = safeCase('phone-existing');
  assert.ok(assessUnifiedEnrollmentManifest(unknown).blockers.includes('CASE_COVERAGE_INCOMPLETE'));
});

test('手機、會員編號或姓名不可當作既有會員認領鍵', () => {
  for (const unsafeKey of ['phone', 'member-number', 'name']) {
    const manifest = safeManifest();
    manifest.cases[1].claimKeys.push(unsafeKey);
    assert.ok(assessUnifiedEnrollmentManifest(manifest).blockers.includes('UNSAFE_CLAIM_KEY'));
  }
});

test('本人驗證前不得顯示歷史資料，也不得自動合併衝突帳號', () => {
  const unverified = safeManifest();
  unverified.cases[2].verifiedBeforeHistory = false;
  assert.ok(assessUnifiedEnrollmentManifest(unverified).blockers.includes('HISTORY_ACCESS_UNVERIFIED'));

  const autoMerge = safeManifest();
  autoMerge.cases[1].autoMerge = true;
  assert.ok(assessUnifiedEnrollmentManifest(autoMerge).blockers.includes('AUTO_MERGE_FORBIDDEN'));
});

test('重複登入不得重複建會員或顯示入會彈窗', () => {
  for (const field of ['duplicateCreationDenied', 'duplicatePopupDenied']) {
    const manifest = safeManifest();
    manifest.cases.find(item => item.kind === 'duplicate-login').membership[field] = false;
    assert.ok(assessUnifiedEnrollmentManifest(manifest).blockers.includes('DUPLICATE_LOGIN_UNSAFE'));
  }
});

test('中斷續辦必須安全回跳、綁驗證、可過期並要求冪等鍵', () => {
  for (const field of ['safeRelativeTargetOnly', 'boundToVerificationProof', 'expires', 'idempotencyKeyRequired']) {
    const manifest = safeManifest();
    manifest.cases.find(item => item.kind === 'interrupted-resume').continuation[field] = false;
    assert.ok(assessUnifiedEnrollmentManifest(manifest).blockers.includes('CONTINUATION_UNSAFE'));
  }
});

test('帳號衝突必須停止寫入並轉人工審查', () => {
  for (const field of ['stopsMutation', 'manualReviewRequired']) {
    const manifest = safeManifest();
    manifest.cases.find(item => item.kind === 'account-conflict').conflict[field] = false;
    assert.ok(assessUnifiedEnrollmentManifest(manifest).blockers.includes('CONFLICT_HANDLING_UNSAFE'));
  }
});

test('行銷同意須獨立可撤銷，並保留個資告知與刪除申請入口', () => {
  for (const field of ['noticePresented', 'deletionRequestRoutePresent', 'marketingConsentSeparate', 'marketingConsentRevocable']) {
    const manifest = safeManifest();
    manifest.cases[0].privacy[field] = false;
    assert.ok(assessUnifiedEnrollmentManifest(manifest).blockers.includes('PRIVACY_FLOW_INCOMPLETE'));
  }
});

test('非合成資料、已碰正式環境或企圖授權發布時必須 fail closed', () => {
  for (const [field, value] of [
    ['syntheticOnly', false],
    ['productionTouched', true],
    ['releaseAuthorized', true],
  ]) {
    const manifest = safeManifest();
    manifest[field] = value;
    assert.deepEqual(assessUnifiedEnrollmentManifest(manifest).blockers, ['SCOPE_VIOLATION']);
  }
});

test('額外欄位與畸形輸入不得被靜默接受，輸出不可被竄改', () => {
  const extra = safeManifest();
  extra.email = 'hidden@example.test';
  assert.deepEqual(assessUnifiedEnrollmentManifest(extra).blockers, ['INVALID_MANIFEST']);
  assert.deepEqual(assessUnifiedEnrollmentManifest(null).blockers, ['INVALID_MANIFEST']);

  const result = assessUnifiedEnrollmentManifest(safeManifest());
  assert.throws(() => result.blockers.push('tamper'), TypeError);
  assert.equal(result.releaseAuthorized, false);
});

test('每個案例的安全旗標都必須是明確布林值', () => {
  const manifest = safeManifest();
  manifest.cases[0].membership.duplicateCreationDenied = 'true';
  assert.deepEqual(assessUnifiedEnrollmentManifest(manifest).blockers, ['INVALID_MANIFEST']);
});
