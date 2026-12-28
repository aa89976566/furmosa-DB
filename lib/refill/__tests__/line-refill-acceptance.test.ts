import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  PAYMENT_PROVIDER_ECPAY,
  amountsForOrderType,
  refillDeliveryRequiresEmptyJar,
} from '@/lib/refill/constants';
import { canTransition } from '@/lib/refill/transitions';
import { canCustomerRedeemJar } from '@/lib/jar-exchange/redeem-code';
import { getRefillStoreCouponDiscount } from '@/lib/coupons/store-discount';
import { formatRefillOrderStatus, memberRewardProgress } from '@/lib/line/member-dashboard';

describe('隔離換罐主流程驗收契約', () => {
  it('第一罐與帶空罐換罐只使用後端固定價格', () => {
    assert.deepEqual(amountsForOrderType('first'), {
      baseAmount: 129,
      extraAmount: 0,
      totalAmount: 129,
    });
    assert.deepEqual(amountsForOrderType('exchange'), {
      baseAmount: 99,
      extraAmount: 0,
      totalAmount: 99,
    });
    assert.equal(refillDeliveryRequiresEmptyJar({ orderType: 'first', deliveryMode: 'first' }), false);
    assert.equal(refillDeliveryRequiresEmptyJar({ orderType: 'exchange', deliveryMode: 'exchange' }), true);
  });

  it('線上付款成功後進入 HQ/POS 等待到店狀態', () => {
    assert.equal(PAYMENT_PROVIDER_ECPAY, 'ecpay');
    assert.equal(canTransition('payment_pending', 'paid_waiting_return'), true);
    assert.equal(formatRefillOrderStatus('paid_waiting_return'), '等待到店領取');
  });

  it('只有發給同一會員的新罐序號可在 LINE 首次入點', () => {
    assert.equal(
      canCustomerRedeemJar({ status: 'issued', redeemedByCustomerId: 'acceptance-member' }, 'acceptance-member'),
      true,
    );
    assert.equal(
      canCustomerRedeemJar({ status: 'issued', redeemedByCustomerId: 'other-member' }, 'acceptance-member'),
      false,
    );
    assert.equal(
      canCustomerRedeemJar({ status: 'used', redeemedByCustomerId: 'acceptance-member' }, 'acceptance-member'),
      false,
    );
  });

  it('所有合作店均使用 10 點換 NT$200 原店折價券', () => {
    assert.equal(getRefillStoreCouponDiscount('acceptance-store', '隔離測試店'), 200);
    assert.equal(getRefillStoreCouponDiscount('zhuwo_zhonghe', '豬窩 中和店'), 200);
    assert.equal(memberRewardProgress(9).canRedeem, false);
    assert.equal(memberRewardProgress(10).canRedeem, true);
  });
});
