import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { memberPreorders } from '@/lib/refill/member-preorders';
import { getRefillEligibility } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';
import { isPreviewCardRun, previewCardMemberAllowed } from '@/lib/payments/ecpay/config';
import { phoneTrial, priorCardTrialId, trialKey } from '@/lib/refill/preview-card';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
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
      const phone = allowed ? phoneTrial() : null;
      const lookup = phone && data.openOrders.find(item => item.id === phone.lookup);
      // This only gates the offer. Recheck both reservations and their
      // payment records in the order transaction when the member confirms.
      const phoneReady = !phone || (isIsolatedPreview() && lookup && priorOrder &&
        lookup.status === 'payment_pending' && lookup.orderType === 'first' && lookup.totalAmount === 129 &&
        lookup.merchantId === data.store.merchantId && lookup.requestedFlavourId === priorOrder.requestedFlavourId &&
        priorOrder.orderType === 'first' && priorOrder.flavourName === '菜菜雞');
      // Only a draft linked by the server's trial key can be recovered after
      // losing the create response. An identical item is not proof of identity.
      const trial = prior ? await prisma.refillOrder.findUnique({
        where: { idempotencyKey: trialKey(customer.customerId, prior), customerId: customer.customerId },
        select: { id: true },
      }) : null;
      const available = priorOrder && data.flavours.some(f =>
        f.id === priorOrder.requestedFlavourId && f.name === '菜菜雞' && f.available);
      const canOffer = phoneReady && !data.moreOpenOrders && !trial && prior && priorOrder &&
        priorOrder.status === 'paid_waiting_return' && priorOrder.totalAmount === 129 &&
        data.store.merchantId === priorOrder.merchantId && data.store.name === '好好寵物美容' && available &&
        !data.openOrders.some(item => item.id !== prior && item.id !== phone?.lookup &&
          item.requestedFlavourId === priorOrder.requestedFlavourId);
      return NextResponse.json({ ...data, cardTrial: {
        member: customer.customerCode, allowed,
        ...(phone && { phoneTrial: true }),
        ...(phone && !canOffer && { blockedReason: trial
          ? '本次測試單已建立，請查看新單，勿重複付款。'
          : phoneReady && !available ? '目前沒有可預購的菜菜雞，請勿重刷舊單。'
          : '未能確認測試條件，原訂單均保留。' }),
        ...(trial && trial.id !== prior && data.openOrders.some(o => o.id === trial.id) ? { trialOrderId: trial.id } : {}),
        ...(canOffer ? { priorOrderId: prior } : {}),
      } });
    }
    return NextResponse.json(data);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
