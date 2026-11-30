export function buildRefillPagePath(input: {
  storeId: string | null;
  orderId: string | null;
  paidHint: boolean;
}): string {
  const query = new URLSearchParams();
  if (input.storeId) query.set('storeId', input.storeId);
  if (input.orderId) query.set('orderId', input.orderId);
  if (input.paidHint) query.set('paid', '1');
  return query.size ? `/liff/refill?${query}` : '/liff/refill';
}

export function isRefillLineLoginExpired(status: number, code: unknown): boolean {
  return status === 401 && code === 'LINE_TOKEN_EXPIRED';
}

export function selectRefillOrderToResume<T extends { status: string; appointmentId: string | null }>(
  orders: readonly T[],
  standalonePreorder: boolean,
): T | undefined {
  const paidOrder = orders.find((order) => order.status === 'awaiting_extra_payment')
    ?? orders.find((order) => ['paid_waiting_return', 'old_container_verified'].includes(order.status));
  if (paidOrder || !standalonePreorder) return paidOrder;

  const standaloneOrders = orders.filter((order) => order.appointmentId === null);
  return standaloneOrders.find((order) => order.status === 'payment_pending')
    ?? standaloneOrders.find((order) => ['draft', 'payment_failed'].includes(order.status));
}
