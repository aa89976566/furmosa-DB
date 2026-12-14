import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCustomerFacingPartnerStore } from '../stores/partner-store-visibility';

test('hides refill acceptance stores and keeps customer-facing partners', () => {
  assert.equal(isCustomerFacingPartnerStore({
    slug: 'acceptance',
    name: 'Codex 換罐驗收店 20261030',
  }), false);
  assert.equal(isCustomerFacingPartnerStore({
    slug: 'mer_0029',
    name: '好好寵物美容',
  }), true);
});
