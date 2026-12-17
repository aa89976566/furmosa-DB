import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { getRefillOrderForCustomer } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { pickupPointStatus } from '@/lib/refill/pickup-points';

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
    const order = await getRefillOrderForCustomer(id, customer.customerId);
    const pickupPoints = await pickupPointStatus(order, customer.customerId);
    return NextResponse.json({ order: {
      ...order, oldContainerSerial: undefined, newContainerSerial: undefined, pickupPoints,
    } });
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
