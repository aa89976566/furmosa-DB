import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatRefillOrderStatus, memberRewardProgress } from '@/lib/line/member-dashboard';

describe('LINE member dashboard helpers', () => {
  it('uses customer-facing preorder status labels', () => {
    assert.equal(formatRefillOrderStatus('payment_pending'), '付款確認中');
    assert.equal(formatRefillOrderStatus('payment_failed', false, true), '付款確認中');
    assert.equal(formatRefillOrderStatus('awaiting_extra_payment', false, true), '補款確認中');
    assert.equal(formatRefillOrderStatus('awaiting_extra_payment', true, true), '付款待核對，請勿再付');
    assert.equal(formatRefillOrderStatus('payment_failed', true), '付款待核對，請勿再付');
    assert.equal(formatRefillOrderStatus('paid_waiting_return', true), '等待到店領取 · 款項待核對');
    assert.equal(formatRefillOrderStatus('paid_waiting_return'), '等待到店領取');
    assert.equal(formatRefillOrderStatus('completed'), '已領取');
    assert.equal(formatRefillOrderStatus('cancelled'), '已取消');
  });

  it('shows progress toward the fixed NT$200 store coupon', () => {
    assert.deepEqual(memberRewardProgress(7), {
      current: 7,
      target: 10,
      remaining: 3,
      canRedeem: false,
      label: '再 3 點可兌換 NT$200 店家折價券',
    });
    assert.equal(memberRewardProgress(10).canRedeem, true);
    assert.equal(memberRewardProgress(10).label, '可兌換 NT$200 店家折價券');
  });
});
