import assert from 'node:assert/strict';
import test from 'node:test';
import * as shopifyExtractor from './shopify-identity-extractor.mjs';

const key = character => character.repeat(64);
const SHOP = key('a');
const OTHER_SHOP = key('b');
const REVISION = key('c');

function registeredRecord(recordKey = key('1'), customerKey = key('2'), values = {}) {
  return {
    recordKey,
    shopScopeKey: SHOP,
    customerState: 'registered',
    customerKey,
    links: {},
    ...values,
  };
}

function snapshot(records = [registeredRecord()], values = {}) {
  return {
    anonymous: true,
    errorFree: true,
    access: 'granted',
    shopScopeKey: SHOP,
    revisionReceipt: {
      revisionKey: REVISION,
      shopScopeKey: SHOP,
      status: 'completed',
      capturedAt: 1_800_000_000_000,
      recordCount: records.length,
    },
    pagination: {
      mode: 'bulk',
      pages: 1,
      terminal: true,
      truncated: false,
      repeatedCursor: false,
    },
    records,
    ...values,
  };
}

test('normalizes registered, guest and missing Shopify customer evidence without contact fallback', () => {
  assert.equal(typeof shopifyExtractor.prepareShopifyIdentitySnapshot, 'function');
  const result = shopifyExtractor.prepareShopifyIdentitySnapshot(snapshot([
    registeredRecord(key('1'), key('2'), { links: { hqMemberKey: key('3') } }),
    {
      recordKey: key('4'), shopScopeKey: SHOP, customerState: 'guest_checkout',
      customerKey: null, links: {},
    },
    {
      recordKey: key('5'), shopScopeKey: SHOP, customerState: 'field_absent',
      customerKey: null, links: { lineSubjectKey: key('6') },
    },
  ]));

  assert.equal(result.source, 'shopify');
  assert.equal(result.revision, REVISION);
  assert.deepEqual(result.missingReasons, { not_applicable: 1, source_field_absent: 1 });
  assert.deepEqual(result.records, [
    {
      source: 'shopify', recordKey: key('1'), hqMemberKey: key('3'),
      shopifyCustomerKey: key('2'), lineSubjectKey: null, refillMemberKey: null,
    },
    {
      source: 'shopify', recordKey: key('4'), hqMemberKey: null,
      shopifyCustomerKey: null, lineSubjectKey: null, refillMemberKey: null,
    },
    {
      source: 'shopify', recordKey: key('5'), hqMemberKey: null,
      shopifyCustomerKey: null, lineSubjectKey: key('6'), refillMemberKey: null,
    },
  ]);
});

test('rejects a receipt or record scoped to a different Shopify shop', () => {
  const receiptMismatch = snapshot();
  receiptMismatch.revisionReceipt.shopScopeKey = OTHER_SHOP;
  assert.equal(shopifyExtractor.prepareShopifyIdentitySnapshot(receiptMismatch), null);

  const recordMismatch = snapshot([registeredRecord(key('1'), key('2'), { shopScopeKey: OTHER_SHOP })]);
  assert.equal(shopifyExtractor.prepareShopifyIdentitySnapshot(recordMismatch), null);
});

test('requires a completed opaque revision receipt with an exact record count', () => {
  const changes = [
    value => { value.revisionReceipt.status = 'running'; },
    value => { value.revisionReceipt.revisionKey = 'raw-bulk-operation-id'; },
    value => { value.revisionReceipt.recordCount = 2; },
    value => { value.revisionReceipt.capturedAt = -1; },
    value => { value.revisionReceipt.email = 'person@example.test'; },
  ];
  for (const change of changes) {
    const value = snapshot(); change(value);
    assert.equal(shopifyExtractor.prepareShopifyIdentitySnapshot(value), null);
  }
});

test('fails closed for incomplete bulk or cursor pagination evidence', () => {
  const changes = [
    value => { value.pagination.mode = 'offset'; },
    value => { value.pagination.pages = 0; },
    value => { value.pagination.terminal = false; },
    value => { value.pagination.truncated = true; },
    value => { value.pagination.repeatedCursor = true; },
    value => { value.pagination.nextCursor = 'opaque-but-not-retained'; },
  ];
  for (const mode of ['bulk', 'cursor']) for (const change of changes) {
    const value = snapshot(); value.pagination.mode = mode; change(value);
    assert.equal(shopifyExtractor.prepareShopifyIdentitySnapshot(value), null);
  }
});

test('rejects raw IDs, contact fields, unknown states and contradictory customer evidence', () => {
  const cases = [
    [{ ...registeredRecord(), customerKey: 'gid://shopify/Customer/123' }],
    [{ ...registeredRecord(), email: 'person@example.test' }],
    [{ ...registeredRecord(), customerState: 'phone_match' }],
    [{ ...registeredRecord(), customerKey: null }],
    [{ ...registeredRecord(), customerState: 'guest_checkout' }],
    [{ ...registeredRecord(), links: { shopifyCustomerKey: key('7') } }],
  ];
  for (const records of cases)
    assert.equal(shopifyExtractor.prepareShopifyIdentitySnapshot(snapshot(records)), null);
});

test('returns a detached result and never exposes the shop scope receipt', () => {
  const input = snapshot();
  const result = shopifyExtractor.prepareShopifyIdentitySnapshot(input);
  input.records[0].customerKey = key('9');
  input.revisionReceipt.revisionKey = key('8');

  assert.equal(result.records[0].shopifyCustomerKey, key('2'));
  assert.equal(result.revision, REVISION);
  assert.equal('shopScopeKey' in result, false);
  assert.equal(JSON.stringify(result).includes(SHOP), false);
});

