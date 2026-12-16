import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { getRefillEligibility } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { isPreviewCardRun, previewCardMemberAllowed } from '@/lib/payments/ecpay/config';
import { priorCardTrialId, trialKey } from '@/lib/refill/preview-card';
import { prisma } from '@/lib/prisma';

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
      const allowed = previewCardMemberAllowed(customer.customerCode);
      const prior = allowed ? priorCardTrialId() : null;
      const priorOrder = prior && data.openOrders.find(item => item.id === prior);
      const canOffer = prior && priorOrder && priorOrder.status === 'paid_waiting_return' &&
        priorOrder.totalAmount === 129 && data.store.merchantId === priorOrder.merchantId &&
        data.store.name === '好好寵物美容' && data.flavours.some(f =>
          f.id === priorOrder.requestedFlavourId && f.name === '菜菜雞' && f.available) &&
        !data.openOrders.some(item => item.id !== prior && item.requestedFlavourId === priorOrder.requestedFlavourId) &&
        !await prisma.refillOrder.findUnique({
          where: { idempotencyKey: trialKey(customer.customerId, prior) }, select: { id: true },
        });
      return NextResponse.json({ ...data, cardTrial: {
        member: customer.customerCode, allowed,
        ...(canOffer ? { priorOrderId: prior } : {}),
      } });
    }
    return NextResponse.json(data);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
