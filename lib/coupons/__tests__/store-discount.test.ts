import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GROOMING_COUPON_DISCOUNT_DEFAULT,
  GROOMING_COUPON_DISCOUNT_ZHUWO,
  formatGroomingCouponDiscountAmount,
  formatGroomingCouponDiscountForStore,
  getGroomingCouponDiscountForStore,
  getGroomingCouponTypeForDiscount,
  isZhuwoPartnerStore,
  formatLineStorePickerLabel,
  buildPostBindPointsHint,
  getRefillStoreCouponDiscount,
  getRefillRewardPolicyForStore,
} from '@/lib/coupons/store-discount';

describe('grooming coupon store discount', () => {
  it('identifies zhuwo stores by slug prefix', () => {
    assert.equal(isZhuwoPartnerStore('zhuwo_zhonghe'), true);
    assert.equal(isZhuwoPartnerStore('zhuwo_banqiao', '板橋店'), true);
    assert.equal(isZhuwoPartnerStore('zhuwo_tucheng'), true);
  });

  it('identifies zhuwo stores by mer_0016 slug', () => {
    assert.equal(isZhuwoPartnerStore('mer_0016'), true);
    assert.equal(isZhuwoPartnerStore('MER_0016'), true);
  });

  it('identifies zhuwo branch merchants by mer_0019 / mer_0020 slug', () => {
    assert.equal(isZhuwoPartnerStore('mer_0019'), true);
    assert.equal(isZhuwoPartnerStore('mer_0020'), true);
  });

  it('only accepts exact legacy zhuwo names, not fuzzy names', () => {
    assert.equal(isZhuwoPartnerStore('unknown_slug', '豬窩 中和店'), true);
    assert.equal(isZhuwoPartnerStore('custom', '豬窩'), false);
    assert.equal(isZhuwoPartnerStore('custom', '新豬窩合作店'), false);
  });

  it('keeps new offers, LINE binding, issuance and the HQ/POS policy at 10 points for NT$200', () => {
    assert.equal(GROOMING_COUPON_DISCOUNT_ZHUWO, 200);
    assert.equal(GROOMING_COUPON_DISCOUNT_DEFAULT, 200);
    for (const [slug, merchantId, name] of [
      ['zhuwo_zhonghe', 'MER-0016', '豬窩 中和店'],
      ['zhuwo_banqiao', 'MER-0019', '豬窩 板橋店'],
      ['zhuwo_tucheng', 'MER-0020', '豬窩 土城店'],
      ['mer_0014', 'MER-0014', '柒沐寵物美容'],
    ]) {
      for (const id of [slug, merchantId, merchantId.toLowerCase().replace('-', '_'), 'unknown']) {
        assert.deepEqual(getRefillRewardPolicyForStore(id, name), {
          points: 10, discountAmount: 200, tier: 'standard_200',
        });
        assert.equal(getGroomingCouponDiscountForStore(id, name), 200);
        assert.equal(getRefillStoreCouponDiscount(id, name), 200);
        assert.equal(formatGroomingCouponDiscountForStore(id, name), `${name} · 200 元`);
        assert.match(buildPostBindPointsHint({ storeId: id, storeName: name }), /10 點.*NT\$200/);
      }
    }
  });

  it('uses the standard discount for other partner stores', () => {
    assert.equal(
      getGroomingCouponDiscountForStore('niuniu', '淡水妞妞'),
      GROOMING_COUPON_DISCOUNT_DEFAULT,
    );
    assert.equal(
      getGroomingCouponDiscountForStore('manlisa', '曼莉莎寵物美容'),
      GROOMING_COUPON_DISCOUNT_DEFAULT,
    );
    assert.equal(
      getGroomingCouponDiscountForStore('mer_0018', '墨菲寵物美學'),
      GROOMING_COUPON_DISCOUNT_DEFAULT,
    );
    assert.equal(
      getGroomingCouponDiscountForStore('mer_0014', '柒沐寵物美容'),
      GROOMING_COUPON_DISCOUNT_DEFAULT,
    );
    assert.equal(
      getGroomingCouponDiscountForStore('pet99', '99寵物美容'),
      GROOMING_COUPON_DISCOUNT_DEFAULT,
    );
  });

  it('formats line store picker label without amount', () => {
    assert.equal(formatLineStorePickerLabel('柒沐寵物美容', 'mer_0014'), '柒沐寵物美容');
    assert.equal(formatLineStorePickerLabel('豬窩 中和店', 'zhuwo_zhonghe'), '豬窩 中和店');
  });

  it('names the bound store in the standard post-bind points hint', () => {
    const zhuwo = buildPostBindPointsHint({
      storeId: 'zhuwo_zhonghe',
      storeName: '豬窩 中和店',
    });
    assert.match(zhuwo, /8 碼/);
    assert.match(zhuwo, /豬窩 中和店/);
    assert.match(zhuwo, /NT\$200/);
    assert.doesNotMatch(zhuwo, /洗澡|美容/);
    assert.match(zhuwo, /累積點數/);

    const other = buildPostBindPointsHint({
      storeId: 'mer_0014',
      storeName: '柒沐寵物美容',
    });
    assert.match(other, /柒沐寵物美容/);
    assert.match(other, /NT\$200/);
  });

  it('uses the same NT$200 store coupon for every refill partner', () => {
    assert.equal(getRefillStoreCouponDiscount('zhuwo_zhonghe', '豬窩 中和店'), 200);
    assert.equal(getRefillStoreCouponDiscount('mer_0014', '柒沐寵物美容'), 200);
  });

  it('keeps issued coupon types and display amounts tied to the original face value', () => {
    assert.equal(formatGroomingCouponDiscountAmount(250), '250 元');
    assert.equal(formatGroomingCouponDiscountAmount(200), '200 元');
    assert.equal(getGroomingCouponTypeForDiscount(250), 'grooming_250');
    assert.equal(getGroomingCouponTypeForDiscount(200), 'grooming_200');
  });
});
