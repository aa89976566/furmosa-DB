import { isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';

// Keep the LIFF page's configuration check independent of the checkout and Prisma.
export function isRefillPaymentAvailable(): boolean {
  return isEcpayCheckoutAllowed() && isEcpayConfigured();
}
