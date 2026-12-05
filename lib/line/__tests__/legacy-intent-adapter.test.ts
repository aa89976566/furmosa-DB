import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { adaptLegacyLineEntry } from '../legacy-intent-adapter';

describe('legacy LINE entry adapter', () => {
  it('routes retired worlds and grooming into safe canonical intents', () => {
    assert.deepEqual(adaptLegacyLineEntry({ type: 'text', value: '一起野放' }), {
      intent: 'main_menu', source: 'legacy_text',
    });
    assert.deepEqual(adaptLegacyLineEntry({ type: 'text', value: '回家' }), {
      intent: 'main_menu', source: 'legacy_text',
    });
    assert.deepEqual(adaptLegacyLineEntry({ type: 'text', value: '預約美容' }), {
      intent: 'shop', source: 'legacy_text',
    });
  });

  it('drops every untrusted parameter from legacy postbacks', () => {
    assert.deepEqual(
      adaptLegacyLineEntry({
        type: 'postback',
        value: 'jd=hub_home&storeId=MER-OLD&variant=OLD-SKU&merchantId=MER-0001',
      }),
      { intent: 'main_menu', source: 'legacy_postback' },
    );
    assert.deepEqual(
      adaptLegacyLineEntry({ type: 'postback', value: 'jd=hub_jar&storeId=MER-OLD' }),
      { intent: 'refill_plan', source: 'legacy_postback' },
    );
  });

  it('fails closed for unknown or transaction-detail actions', () => {
    assert.equal(adaptLegacyLineEntry({ type: 'postback', value: 'jd=shop_product&variant=123' }), null);
    assert.equal(adaptLegacyLineEntry({ type: 'postback', value: 'jd=unknown' }), null);
    assert.equal(adaptLegacyLineEntry({ type: 'text', value: '預約美容?storeId=MER-OLD' }), null);
  });
});
