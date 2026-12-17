import { REFILL_REWARD_POINTS, REFILL_STORE_COUPON_DISCOUNT } from '@/lib/coupons/store-discount';

const REFILL_ORDER_STATUS_LABELS: Record<string, string> = {
  draft: '尚未付款',
  payment_pending: '等待付款',
  paid_waiting_return: '等待到店領取',
  old_container_verified: '店家處理中',
  completed: '已領取',
  payment_failed: '付款失敗',
  cancelled: '已取消',
  expired: '已失效',
  awaiting_extra_payment: '等待補款',
};

export function formatRefillOrderStatus(status: string): string {
  return REFILL_ORDER_STATUS_LABELS[status] ?? '處理中';
}

export function memberRewardProgress(pointsBalance: number) {
  const target = REFILL_REWARD_POINTS;
  const current = Math.max(0, pointsBalance);
  const canRedeem = current >= target;
  const remaining = Math.max(0, target - current);
  const coupon = `NT$${REFILL_STORE_COUPON_DISCOUNT} 店家折價券`;
  return {
    current,
    target,
    remaining,
    canRedeem,
    label: canRedeem
      ? `可兌換 ${coupon}`
      : `再 ${remaining} 點可兌換 ${coupon}`,
  };
}
