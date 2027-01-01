import assert from 'node:assert/strict';
import test from 'node:test';

import { assessBindingSchemaProposal } from './03-binding-schema-impact.mjs';

function safeProposal() {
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
    approvals: ['data-owner', 'security', 'oms'],
  };
}

test('完整且未執行的方案只能進入人工 schema 審查，不會被標示可部署', () => {
  const result = assessBindingSchemaProposal(safeProposal());
  assert.deepEqual(result, {
    decision: 'ready-for-human-schema-review',
    blockers: [],
    schemaMutationAuthorized: false,
  });
});

test('任何 schema、migration 或正式環境異動都會阻擋', () => {
  for (const field of ['schemaChanged', 'migrationCreated', 'productionTouched']) {
    const proposal = safeProposal();
    proposal.changeState[field] = true;
    assert.deepEqual(assessBindingSchemaProposal(proposal).blockers, ['CHANGE_ALREADY_EXECUTED']);
  }
});

test('三個外部來源都必須使用 provider + scope + identifier 唯一鍵', () => {
  for (const mutate of [
    p => p.mapping.externalIdentities.pop(),
    p => { p.mapping.externalIdentities[0].scope = []; },
    p => { p.mapping.externalIdentities[1].uniqueness = 'identifier-only'; },
    p => { p.mapping.externalIdentities.push({...p.mapping.externalIdentities[0]}); },
  ]) {
    const proposal = safeProposal();
    mutate(proposal);
    assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('IDENTITY_SCOPE_NOT_UNIQUE'));
  }
});

test('手機、會員編號或姓名不可當認領鍵，也不可自動合併', () => {
  for (const field of ['usesPhoneMemberNumberOrNameAsClaimKey', 'autoMerge']) {
    const proposal = safeProposal();
    proposal.mapping[field] = true;
    assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('UNSAFE_MATCH_OR_MERGE'));
  }
});

test('本人驗證證明必須過期且綁定完整身分與代數', () => {
  for (const mutate of [
    p => { p.verification.requiredBeforeLink = false; },
    p => { p.verification.approvedMethods = ['phone']; },
    p => { p.verification.approvedMethods.push('phone'); },
    p => { p.verification.proofExpires = false; },
    p => { p.verification.proofBoundTo = p.verification.proofBoundTo.filter(x => x !== 'generation'); },
  ]) {
    const proposal = safeProposal();
    mutate(proposal);
    assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('VERIFICATION_INCOMPLETE'));
  }
});

test('換綁必須遞增代數、留下事件、拒絕舊代數並支援冪等重試', () => {
  for (const field of ['generationMonotonic', 'revokeEvent', 'replaceEvent', 'oldGenerationDenied', 'idempotencyKeyRequired']) {
    const proposal = safeProposal();
    proposal.lifecycle[field] = false;
    assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('LIFECYCLE_INCOMPLETE'));
  }
});

test('稽核與回復條件缺一即阻擋', () => {
  for (const [section, fields, code] of [
    ['audit', ['appendOnly', 'actorRecorded', 'beforeAfterGenerationRecorded', 'rawPiiExcluded'], 'AUDIT_INCOMPLETE'],
    ['recovery', ['durableCheckpoint', 'rollbackPointer', 'staleCheckpointRejected'], 'RECOVERY_INCOMPLETE'],
  ]) {
    for (const field of fields) {
      const proposal = safeProposal();
      proposal[section][field] = false;
      assert.ok(assessBindingSchemaProposal(proposal).blockers.includes(code));
    }
  }
});

test('合法會員權益必須留在會員主體，訂單歸戶與換綁分離', () => {
  for (const field of ['stayWithMember', 'orderAttributionSeparate', 'noAutomaticTransfer']) {
    const proposal = safeProposal();
    proposal.rights[field] = false;
    assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('RIGHTS_PRESERVATION_INCOMPLETE'));
  }
});

test('缺少人工核准或畸形輸入一律 fail closed，輸出不可被外部竄改', () => {
  const proposal = safeProposal();
  proposal.approvals = ['security'];
  assert.ok(assessBindingSchemaProposal(proposal).blockers.includes('APPROVALS_INCOMPLETE'));
  assert.deepEqual(assessBindingSchemaProposal(null).blockers, ['INVALID_PROPOSAL']);

  const result = assessBindingSchemaProposal(safeProposal());
  assert.throws(() => result.blockers.push('tamper'), TypeError);
  assert.equal(result.schemaMutationAuthorized, false);
});
