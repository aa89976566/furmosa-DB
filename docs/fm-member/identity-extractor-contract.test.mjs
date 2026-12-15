import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as contract from './identity-extractor-contract.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const fields = {
  hq: 'hqMemberKey',
  shopify: 'shopifyCustomerKey',
  line: 'lineSubjectKey',
  refill: 'refillMemberKey',
};

function record(name, stableKey = hash('stable:' + name), values = {}) {
  return {
    recordKey: hash('record:' + name),
    stableKey,
    missingReason: stableKey === null ? 'source_null' : null,
    links: {},
    ...values,
  };
}

function batch(source = 'hq', records = [record(source + ':1')]) {
  return {
    source,
    complete: true,
    errorFree: true,
    anonymous: true,
    access: 'granted',
    revision: source + '-revision-1',
    capturedAt: 1_800_000_000_000,
    pagination: {
      mode: 'cursor',
      pages: 1,
      rows: records.length,
      terminal: true,
      truncated: false,
      repeatedCursor: false,
    },
    records,
  };
}

test('maps each source stable identity into its authoritative normalized field', () => {
  assert.equal(typeof contract.prepareAnonymousIdentityBatch, 'function');
  assert.deepEqual(contract.IDENTITY_AUTHORITIES, {
    hq: { field: 'hqMemberKey', authority: 'hq_customer_record' },
    shopify: { field: 'shopifyCustomerKey', authority: 'shopify_customer_id_scoped_to_shop' },
    line: { field: 'lineSubjectKey', authority: 'line_user_subject_scoped_to_channel' },
    refill: { field: 'refillMemberKey', authority: 'refill_member_record' },
  });

  for (const [source, ownField] of Object.entries(fields)) {
    const stableKey = hash(source + ':stable');
    const result = contract.prepareAnonymousIdentityBatch(batch(source, [record(source, stableKey)]));
    assert.equal(result.source, source);
    assert.equal(result.records[0][ownField], stableKey);
    for (const field of Object.values(fields))
      if (field !== ownField) assert.equal(result.records[0][field], null);
  }
});

test('keeps explicit missing reasons as aggregate counts and accepts a complete empty page', () => {
  const missing = [
    record('a', null, { missingReason: 'source_null' }),
    record('b', null, { missingReason: 'source_field_absent' }),
    record('c', null, { missingReason: 'not_retained' }),
    record('d', null, { missingReason: 'not_applicable' }),
  ];
  const result = contract.prepareAnonymousIdentityBatch(batch('shopify', missing));
  assert.deepEqual(result.missingReasons, {
    source_null: 1,
    source_field_absent: 1,
    not_retained: 1,
    not_applicable: 1,
  });

  const empty = batch('line', []);
  empty.pagination.mode = 'single';
  const emptyResult = contract.prepareAnonymousIdentityBatch(empty);
  assert.equal(emptyResult.records.length, 0);
  assert.deepEqual(emptyResult.missingReasons, {});
});

test('rejects contradictory or unclassified stable identity absence', () => {
  const cases = [
    record('present-with-reason', hash('present'), { missingReason: 'source_null' }),
    record('missing-without-reason', null, { missingReason: null }),
    record('unknown-reason', null, { missingReason: 'permission_denied' }),
  ];
  for (const value of cases)
    assert.equal(contract.prepareAnonymousIdentityBatch(batch('hq', [value])), null);
});

test('fails closed when pagination cannot prove a complete snapshot', () => {
  const changes = [
    value => { value.pagination.pages = 0; },
    value => { value.pagination.rows = 2; },
    value => { value.pagination.terminal = false; },
    value => { value.pagination.truncated = true; },
    value => { value.pagination.repeatedCursor = true; },
    value => { value.pagination.mode = 'offset'; },
    value => { value.pagination.nextCursor = 'secret'; },
  ];
  for (const change of changes) {
    const value = batch(); change(value);
    assert.equal(contract.prepareAnonymousIdentityBatch(value), null);
  }
});

test('fails closed on access, source, revision, time or snapshot integrity errors', () => {
  const changes = [
    value => { value.complete = false; },
    value => { value.errorFree = false; },
    value => { value.anonymous = false; },
    value => { value.access = 'permission_denied'; },
    value => { value.source = 'phone'; },
    value => { value.revision = ''; },
    value => { value.capturedAt = -1; },
    value => { value.records = null; },
    value => { value.email = 'person@example.test'; },
  ];
  for (const change of changes) {
    const value = batch(); change(value);
    assert.equal(contract.prepareAnonymousIdentityBatch(value), null);
  }
});

test('rejects raw keys, extra record fields, own-field links and duplicate records', () => {
  const good = record('good');
  const cases = [
    [{ ...good, recordKey: 'raw-record-id' }],
    [{ ...good, stableKey: 'raw-member-id' }],
    [{ ...good, phone: '0900000000' }],
    [{ ...good, links: { lineSubjectKey: 'raw-line-id' } }],
    [{ ...good, links: { hqMemberKey: hash('duplicate-own-field') } }],
    [good, { ...good }],
  ];
  for (const records of cases)
    assert.equal(contract.prepareAnonymousIdentityBatch(batch('hq', records)), null);
});

test('normalizes only cross-system digest links and returns a detached copy', () => {
  const source = record('linked', hash('hq'), {
    links: {
      shopifyCustomerKey: hash('shopify'),
      lineSubjectKey: hash('line'),
      refillMemberKey: null,
    },
  });
  const input = batch('hq', [source]);
  const result = contract.prepareAnonymousIdentityBatch(input);
  assert.deepEqual(result.records[0], {
    source: 'hq',
    recordKey: hash('record:linked'),
    hqMemberKey: hash('hq'),
    shopifyCustomerKey: hash('shopify'),
    lineSubjectKey: hash('line'),
    refillMemberKey: null,
  });

  input.records[0].links.lineSubjectKey = hash('changed');
  assert.equal(result.records[0].lineSubjectKey, hash('line'));
  assert.equal('missingReason' in result.records[0], false);
});

