import assert from 'node:assert/strict';
import test from 'node:test';

import { createBindingSchemaProposalManifest } from './03-binding-schema-proposal-manifest.mjs';

const digest = character => character.repeat(64);

function receipts() {
  return ['hq', 'shopify', 'line', 'refill'].map((source, index) => ({
    source,
    scopeDigest: digest(String(index + 1)),
    revisionDigest: digest(String(index + 5)),
    capturedAt: 100,
    rowCount: index + 1,
    complete: true,
    errorFree: true,
    anonymous: true,
    readOnly: true,
  }));
}

function input(values = {}) {
  return {
    receipts: receipts(),
    evaluatedAt: 120,
    maxAgeSeconds: 30,
    approvals: [],
    ...values,
  };
}

test('四來源收據完整時仍因人工核准未完成而保持 blocked', () => {
  const result = createBindingSchemaProposalManifest(input());
  assert.deepEqual(result.evidence, {
    decision: 'accepted-anonymous-receipts',
    sourceCount: 4,
    rowCount: 10,
  });
  assert.deepEqual(result.assessment, {
    decision: 'blocked',
    blockers: ['APPROVALS_INCOMPLETE'],
    schemaMutationAuthorized: false,
  });
  assert.deepEqual(result.proposal.approvals, []);
});

test('三方人工核准齊備也只進入人工 schema 審查，不授權異動', () => {
  const result = createBindingSchemaProposalManifest(input({
    approvals: ['data-owner', 'security', 'oms'],
  }));
  assert.equal(result.assessment.decision, 'ready-for-human-schema-review');
  assert.equal(result.assessment.schemaMutationAuthorized, false);
});

test('缺少、重複或未知來源一律拒絕，不產生半套提案', () => {
  for (const change of [
    value => value.pop(),
    value => value.push({ ...value[0] }),
    value => { value[0].source = 'phone'; },
  ]) {
    const sourceReceipts = receipts();
    change(sourceReceipts);
    const result = createBindingSchemaProposalManifest(input({ receipts: sourceReceipts }));
    assert.deepEqual(result, {
      evidence: { decision: 'blocked', blockers: ['SOURCE_EVIDENCE_INCOMPLETE'], sourceCount: 0, rowCount: 0 },
      proposal: null,
      assessment: { decision: 'blocked', blockers: ['SOURCE_EVIDENCE_INCOMPLETE'], schemaMutationAuthorized: false },
    });
  }
});

test('收據拒絕逐筆資料、聯絡欄位與任何未定義欄位', () => {
  for (const [field, value] of [
    ['records', []],
    ['email', 'hidden@example.test'],
    ['phone', '0900000000'],
    ['name', 'hidden'],
    ['extra', true],
  ]) {
    const sourceReceipts = receipts();
    sourceReceipts[0][field] = value;
    assert.equal(createBindingSchemaProposalManifest(input({ receipts: sourceReceipts })).proposal, null);
  }
});

test('完整、匿名、唯讀、無錯誤條件缺一即拒絕', () => {
  for (const field of ['complete', 'errorFree', 'anonymous', 'readOnly']) {
    const sourceReceipts = receipts();
    sourceReceipts[0][field] = false;
    assert.equal(createBindingSchemaProposalManifest(input({ receipts: sourceReceipts })).proposal, null);
  }
});

test('scope、revision、筆數與時間證據畸形時 fail closed', () => {
  for (const change of [
    value => { value[0].scopeDigest = 'raw-shop'; },
    value => { value[0].revisionDigest = 'raw-revision'; },
    value => { value[0].rowCount = -1; },
    value => { value[0].capturedAt = 121; },
    value => { value[0].capturedAt = 89; },
  ]) {
    const sourceReceipts = receipts();
    change(sourceReceipts);
    assert.equal(createBindingSchemaProposalManifest(input({ receipts: sourceReceipts })).proposal, null);
  }
});

test('時效截止不含，剛好到期也必須重新取得收據', () => {
  const sourceReceipts = receipts();
  sourceReceipts[0].capturedAt = 90;
  const result = createBindingSchemaProposalManifest(input({ receipts: sourceReceipts }));
  assert.equal(result.proposal, null);
  assert.deepEqual(result.assessment.blockers, ['SOURCE_EVIDENCE_INCOMPLETE']);
});

test('輸出不含 scope、revision digest 或逐筆識別，並且不可被竄改', () => {
  const sourceReceipts = receipts();
  const result = createBindingSchemaProposalManifest(input({ receipts: sourceReceipts }));
  const serialized = JSON.stringify(result);
  for (const receipt of sourceReceipts) {
    assert.equal(serialized.includes(receipt.scopeDigest), false);
    assert.equal(serialized.includes(receipt.revisionDigest), false);
  }
  assert.equal(serialized.includes('records'), false);
  assert.throws(() => result.proposal.approvals.push('tamper'), TypeError);
  assert.throws(() => { result.evidence.rowCount = 99; }, TypeError);
});

test('畸形輸入與不合理時效設定不會拋錯或產生提案', () => {
  for (const value of [null, {}, input({ receipts: null }), input({ maxAgeSeconds: 0 }), input({ evaluatedAt: -1 })]) {
    const result = createBindingSchemaProposalManifest(value);
    assert.equal(result.proposal, null);
    assert.equal(result.assessment.decision, 'blocked');
  }
});

test('未知、重複或非文字的人工核准證據一律拒絕', () => {
  for (const approvals of [
    ['data-owner', 'security', 'oms', 'manager'],
    ['data-owner', 'security', 'security'],
    ['data-owner', 'security', { role: 'oms' }],
  ]) {
    const result = createBindingSchemaProposalManifest(input({ approvals }));
    assert.equal(result.proposal, null);
    assert.deepEqual(result.assessment.blockers, ['APPROVAL_EVIDENCE_INVALID']);
  }
});

test('頂層額外資料不會被忽略後放進提案流程', () => {
  const result = createBindingSchemaProposalManifest({ ...input(), records: [] });
  assert.equal(result.proposal, null);
  assert.deepEqual(result.assessment.blockers, ['MANIFEST_INPUT_INVALID']);
});
