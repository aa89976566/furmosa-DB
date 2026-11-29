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
