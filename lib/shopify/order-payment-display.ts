export function shopifyPaymentDisplay(input: {
  financialStatus: string;
  hqPaymentStatus: string;
  shippingFee: string;
  active: boolean;
  adjusted: boolean;
  cod: boolean;
}) {
  if (!input.active) return 'inactive';
  if (input.adjusted) return 'review';
  if (input.financialStatus === 'paid' && input.hqPaymentStatus === 'paid') {
    if (!/^\d+(?:\.\d+)?$/.test(input.shippingFee)) return 'paid-unknown-shipping';
    return Number(input.shippingFee) === 0 ? 'free' : 'shipping-paid';
  }
  if (input.hqPaymentStatus === 'paid' || input.financialStatus === 'paid') return 'review';
  if (input.cod) return 'cod';
  if (input.financialStatus === 'pending') return 'pending';
  return 'review';
}
