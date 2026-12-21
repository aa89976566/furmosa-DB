import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { getRefillOrderForCustomer } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { pickupEntryEnabled, pickupPointStatus } from '@/lib/refill/pickup-points';
import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { prisma } from '@/lib/prisma';
import { previewReadTime } from '@/lib/line/preview-read-time';

export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  props: { params: Promise<Promise<{ id: string }> | { id: string }> }
) {
  const params = await props.params;
  const timer = previewReadTime('receipt');
  try {
    const { id } = await Promise.resolve(params);
    const body = (await req.json()) as { idToken?: string };
    const customer = await requireRefillCustomer(body.idToken ?? '');
    timer.mark('member');
    const order = await getRefillOrderForCustomer(id, customer.customerId);
    timer.mark('order');
    const pickupPoints = await pickupPointStatus(order, customer.customerId);
    timer.mark('credit');
    const response = NextResponse.json({ order: {
      ...order, oldContainerSerial: undefined, newContainerSerial: undefined, pickupPoints,
      canCheckPickup: pickupEntryEnabled() && order.status === 'paid_waiting_return',
      pickupBalance: pickupPoints === 'credited' ? await getStorePointsBalance(prisma, customer.customerId, order.merchantId) : undefined,
    } });
    timer.finish();
    return response;
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
