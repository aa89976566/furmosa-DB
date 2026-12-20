import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { memberPreorders } from '@/lib/refill/member-preorders';
import { getRefillEligibility } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { isPreviewCardRun, previewCardMemberAllowed } from '@/lib/payments/ecpay/config';
import { lookupTrial, mobileTrialKey, priorCardTrialId, trialKey } from '@/lib/refill/preview-card';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      idToken?: string;
      checkoutKey?: string;
      ordersAfter?: string;
    };
    const customer = await requireRefillCustomer(body.idToken ?? '');
    if (body.ordersAfter !== undefined) {
      return NextResponse.json(await memberPreorders(customer.customerId, 'open', body.ordersAfter));
    }
    const data = await getRefillEligibility({
      customerId: customer.customerId,
      customerName: customer.name,
      checkoutKey: body.checkoutKey,
    });
    if (isPreviewCardRun()) {
      const allowed = previewCardMemberAllowed(customer.customerCode);
      const prior = allowed ? priorCardTrialId() : null;
      const priorOrder = prior && data.openOrders.find(item => item.id === prior);
      // Only a draft linked by the server's trial key can be recovered after
      // losing the create response. An identical item is not proof of identity.
      const trial = prior ? await prisma.refillOrder.findUnique({
        where: { idempotencyKey: trialKey(customer.customerId, prior), customerId: customer.customerId },
        select: { id: true },
      }) : null;
      const qualified = !lookupTrial() || (prior && priorOrder && await prisma.refillOrder.findUnique({
        where: { idempotencyKey: mobileTrialKey(customer.customerId, prior), customerId: customer.customerId,
          merchantId: data.store.merchantId, requestedFlavourId: priorOrder.requestedFlavourId,
          orderType: 'first', status: 'completed', totalAmount: 129, paidAt: { not: null } },
        select: { id: true },
      }));
      const canOffer = qualified && !data.moreOpenOrders && !trial && prior && priorOrder && priorOrder.status === 'paid_waiting_return' &&
        priorOrder.totalAmount === 129 && data.store.merchantId === priorOrder.merchantId &&
        data.store.name === '好好寵物美容' && data.flavours.some(f =>
          f.id === priorOrder.requestedFlavourId && f.name === '菜菜雞' && f.available) &&
        !data.openOrders.some(item => item.id !== prior && item.requestedFlavourId === priorOrder.requestedFlavourId);
      return NextResponse.json({ ...data, cardTrial: {
        member: customer.customerCode, allowed,
        ...(trial && trial.id !== prior && data.openOrders.some(o => o.id === trial.id) ? { trialOrderId: trial.id } : {}),
        ...(canOffer ? { priorOrderId: prior, lookupOnly: lookupTrial() } : {}),
        ...(allowed && lookupTrial() && !canOffer && !trial ? { lookupBlocked: !qualified ? '原測試資格不符' :
          !data.flavours.some(f => f.name === '菜菜雞' && f.available) ? '菜菜雞沒有可預購庫存' : '未符合另開測試單條件' } : {}),
      } });
    }
    return NextResponse.json(data);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
