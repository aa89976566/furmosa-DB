import { NextResponse } from 'next/server';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { toRefillHttp } from '@/lib/refill/errors';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> | { id: string } }) {
  try {
    const { id } = await props.params;
    const body = await req.json();
    if (typeof body?.code !== 'string') {
      return NextResponse.json({ error: '請輸入罐底 8 位序號' }, { status: 400 });
    }
    const customer = await requireRefillCustomer(typeof body.idToken === 'string' ? body.idToken : '');
    const result = await redeemJarCode(customer.customerId, body.code, id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ code: result.code, pointsEarned: result.pointsEarned, balanceAfter: result.balanceAfter });
  } catch (error) {
    const { body, status } = toRefillHttp(error);
    return NextResponse.json(body, { status });
  }
}
