import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCouponListMessages,
  buildGroomingRedeemConfirmMessages,
  formatGroomingRedeemSuccessMessage,
} from '@/lib/line/coupon-menu';

describe('refill store coupon copy', () => {
  it('lets members with no issued coupon check their current balance in one tap', () => {
    const raw = JSON.stringify(buildCouponListMessages({ available: [], redeemed: [], expired: [] }));
    assert.match(raw, /查看我的點數/);
    assert.match(raw, /jd=cp_points/);
    assert.doesNotMatch(raw, /https?:|cp_groom_ok/);
  });

  it('confirms an NT$200 coupon locked to the member store without beauty wording', () => {
    const raw = JSON.stringify(
      buildGroomingRedeemConfirmMessages({
        revision: 'ledger-revision',
        storeId: 'mer_0014',
        storeName: '柒沐寵物美容',
        pointsBalance: 10,
        discountAmount: 200,
      }),
    );

    assert.match(raw, /NT\$200 店家折價券/);
    assert.match(raw, /僅限 柒沐寵物美容/);
    assert.ok(raw.includes('jd=cp_groom_ok&rev=ledger-revision'));
    assert.ok(raw.includes('確認後扣 10 點，剩 0 點'));
    assert.doesNotMatch(raw, /https?:/);
    assert.doesNotMatch(raw, /兌換美容折/);
  });

  it('shows store, expiry and remaining points after redemption', () => {
    const text = formatGroomingRedeemSuccessMessage({
      couponCode: 'FURMOSA-1234',
      storeName: '柒沐寵物美容',
      discountAmount: 200,
      expiresAt: new Date('2026-12-31T00:00:00.000Z'),
      balanceAfter: 0,
    });

    assert.match(text, /FURMOSA-1234/);
    assert.match(text, /200 元/);
    assert.match(text, /柒沐寵物美容/);
    assert.match(text, /剩餘點數：0 點/);
  });
});
