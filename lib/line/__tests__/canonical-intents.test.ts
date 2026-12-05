import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeParsedKind,
  parseCanonicalLineIntent,
} from '../canonical-intents';

describe('canonical LINE intents', () => {
  it('maps the six public entry labels to one stable intent each', () => {
    assert.equal(parseCanonicalLineIntent('線上購物'), 'shop');
    assert.equal(parseCanonicalLineIntent('換罐計畫'), 'refill_plan');
    assert.equal(parseCanonicalLineIntent('會員中心'), 'member_center');
    assert.equal(parseCanonicalLineIntent('輸入序號'), 'redeem_serial');
    assert.equal(parseCanonicalLineIntent('點數折價券'), 'points_coupons');
    assert.equal(parseCanonicalLineIntent('申請合作'), 'partner_apply');
  });

  it('maps legacy grooming to shop and retired worlds to the safe main menu', () => {
    assert.equal(parseCanonicalLineIntent('預約美容'), 'shop');
    assert.equal(parseCanonicalLineIntent('漂亮一下'), 'shop');
    assert.equal(parseCanonicalLineIntent('一起野放'), 'main_menu');
    assert.equal(parseCanonicalLineIntent('回家'), 'main_menu');
    assert.equal(canonicalizeParsedKind('comic_roam'), 'main_menu');
    assert.equal(canonicalizeParsedKind('comic_home'), 'main_menu');
  assert.equal(canonicalizeParsedKind('events_center'), 'main_menu');
  assert.equal(canonicalizeParsedKind('jiba_unbox'), 'main_menu');
  assert.equal(canonicalizeParsedKind('unboxing'), 'main_menu');
  });

  it('does not accept parameters appended to legacy labels', () => {
    assert.equal(parseCanonicalLineIntent('預約美容?storeId=MER-OLD'), null);
    assert.equal(parseCanonicalLineIntent('回家 sku=OLD-SKU'), null);
    assert.equal(parseCanonicalLineIntent('一起野放&merchantId=MER-0001'), null);
  });

  it('canonicalizes existing parsed kinds without changing transaction detail kinds', () => {
    assert.equal(canonicalizeParsedKind('shop_home'), 'shop');
    assert.equal(canonicalizeParsedKind('hub_jar'), 'refill_plan');
    assert.equal(canonicalizeParsedKind('status'), 'member_center');
    assert.equal(canonicalizeParsedKind('jar_enter'), 'redeem_serial');
    assert.equal(canonicalizeParsedKind('savings'), 'points_coupons');
    assert.equal(canonicalizeParsedKind('partner_apply'), 'partner_apply');
    assert.equal(canonicalizeParsedKind('jar_code'), null);
    assert.equal(canonicalizeParsedKind('shop_category'), null);
  });
});
