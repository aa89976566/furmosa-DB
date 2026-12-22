import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { getCollectedRefillOrderForCustomer, getRefillOrderForCustomer } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { pickupEntryEnabled, pickupPointStatus } from '@/lib/refill/pickup-points';
import { getStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { prisma } from '@/lib/prisma';
import { previewReadTime } from '@/lib/line/preview-read-time';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
type RouteContext = { params: Promise<{ id: string }> };

// Warm only the Preview function while LINE initializes. No member,
// receipt, payment service or timing record is involved in this request.
export async function HEAD(_req: Request, { params }: RouteContext) {
  const warm = (await params).id === 'preview-warm' && pickupEntryEnabled();
  return new Response(null, { status: warm ? 204 : 404, headers });
}

export async function POST(req: Request, { params }: RouteContext) {
  const timer = previewReadTime('receipt');
  try {
    const { id } = await params;
    const body = (await req.json()) as { idToken?: string; view?: string };
    const collected = body.view === 'collected';
    if (collected && !pickupEntryEnabled()) return new Response(null, { status: 404, headers });
    const customer = await requireRefillCustomer(body.idToken ?? '');
    timer.mark('member');
    const order = collected
      ? await getCollectedRefillOrderForCustomer(id, customer.customerId)
      : await getRefillOrderForCustomer(id, customer.customerId);
    timer.mark('order');
    const pickupPoints = await pickupPointStatus(order, customer.customerId);
    timer.mark('credit');
    const response = NextResponse.json({ order: {
      ...order, oldContainerSerial: undefined, newContainerSerial: undefined, pickupPoints,
      canCheckPickup: pickupEntryEnabled() && order.status === 'paid_waiting_return',
      pickupBalance: pickupPoints === 'credited' ? await getStorePointsBalance(prisma, customer.customerId, order.merchantId) : undefined,
    } }, { headers });
    timer.finish();
    return response;
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status, headers });
  }
}
