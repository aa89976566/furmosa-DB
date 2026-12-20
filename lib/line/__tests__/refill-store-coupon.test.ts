import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCouponListMessages,
  buildGroomingRedeemConfirmMessages,
  formatGroomingRedeemSuccessMessage,
  formatUsedCouponError,
} from '@/lib/line/coupon-menu';

describe('refill store coupon copy', () => {
  it('主機為 UTC 時，領券、票夾與已使用提示皆以台北午夜切換月份', () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      const ticket = {
        id: 'ticket', couponCode: 'FURMOSA-1234', storeId: 'original', storeName: '原店', discountAmount: 200,
        type: 'grooming_200', pointsUsed: 10, status: 'redeemed' as const, createdAt: new Date('2027-01-03T00:00:00Z'),
        expiresAt: new Date('2027-01-31T16:05:00Z'), redeemedAt: new Date('2027-01-31T16:04:00Z'),
        redeemedStore: '原店', redeemedBy: null,
      };
      const card = JSON.stringify(buildCouponListMessages({ available: [], redeemed: [ticket], expired: [] }));
      assert.ok(card.includes('有效期限：2027/02/01'));
      assert.ok(card.includes('使用時間：2027/02/01 00:04'));
      assert.ok(formatGroomingRedeemSuccessMessage({ ...ticket, balanceAfter: 0 }).includes('有效期限：2027/02/01'));
      assert.ok(formatUsedCouponError(ticket).includes('核銷時間：2027/02/01 00:04'));
      assert.ok(formatUsedCouponError({ ...ticket, redeemedAt: new Date('2027-01-31T15:59:59Z') })
        .includes('核銷時間：2027/01/31 23:59'));
    } finally {
      if (previous == null) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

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
