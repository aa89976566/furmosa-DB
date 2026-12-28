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
  const target = 10;
  const current = Math.max(0, pointsBalance);
  const towardNext = current % target;
  const canRedeem = current >= target;
  const remaining = canRedeem ? 0 : target - towardNext;
  return {
    current,
    target,
    remaining,
    canRedeem,
    label: canRedeem
      ? '可兌換 NT$200 店家折價券'
      : `再 ${remaining} 點可兌換 NT$200 店家折價券`,
  };
}
