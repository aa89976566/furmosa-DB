import { after, NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { initiateRefillPayment } from '@/lib/refill/payment';
import { toRefillHttp } from '@/lib/refill/errors';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  props: { params: Promise<Promise<{ id: string }> | { id: string }> }
) {
  const params = await props.params;
  try {
    const { id } = await Promise.resolve(params);
    const body = (await req.json()) as { idToken?: string };
    const customer = await requireRefillCustomer(body.idToken ?? '');
    const result = await initiateRefillPayment({
      orderId: id,
      customerId: customer.customerId,
      purpose: 'refill',
    });
    if (process.env.VERCEL_ENV === 'preview' && process.env.ECPAY_PREVIEW_RECONCILE_ENABLED === 'true') {
      // The payment has already been created. A queue outage must never prompt
      // a second checkout. Publish from this request, not the customer's phone.
      after(async () => {
        try {
          const { schedulePaymentLookups } = await import('@/lib/refill/preview-payment-queue');
          await schedulePaymentLookups(result.paymentOrderId);
        } catch { console.warn('refill-preview: schedule unavailable'); }
      });
    }
    return NextResponse.json(result);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
