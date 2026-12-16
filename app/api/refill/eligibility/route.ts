import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { getRefillEligibility } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { isPreviewCardRun, previewCardMemberAllowed } from '@/lib/payments/ecpay/config';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      idToken?: string;
    };
    const customer = await requireRefillCustomer(body.idToken ?? '');
    const data = await getRefillEligibility({
      customerId: customer.customerId,
      customerName: customer.name,
    });
    if (isPreviewCardRun()) {
      return NextResponse.json({ ...data, cardTrial: {
        member: customer.customerCode, allowed: previewCardMemberAllowed(customer.customerCode),
      } });
    }
    return NextResponse.json(data);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
