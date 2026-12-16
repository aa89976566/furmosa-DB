import { NextResponse } from 'next/server';
import { requireRefillCustomer } from '@/lib/refill/auth-customer';
import { createRefillOrder, getRefillOrderForCustomer } from '@/lib/refill/service';
import { toRefillHttp } from '@/lib/refill/errors';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      idToken?: string;
      requestedFlavourId?: string;
      requestedOrderType?: 'first' | 'exchange';
      amount?: number;
      idempotencyKey?: string;
      previewPriorOrderId?: string;
    };
    if (!body.requestedFlavourId?.trim()) {
      return NextResponse.json({ error: '請選擇換罐品項。' }, { status: 400 });
    }
    if (!body.requestedOrderType || !['first', 'exchange'].includes(body.requestedOrderType)) {
      return NextResponse.json({ error: '請選擇第一次買罐或換罐。' }, { status: 400 });
    }
    const customer = await requireRefillCustomer(body.idToken ?? '');
    const { order, reused } = await createRefillOrder({
      customerId: customer.customerId,
      requestedFlavourId: body.requestedFlavourId,
      requestedOrderType: body.requestedOrderType,
      clientAmount: body.amount,
      idempotencyKey: body.idempotencyKey,
      previewPriorOrderId: body.previewPriorOrderId,
    });
    const detail = await getRefillOrderForCustomer(order.id, customer.customerId);
    return NextResponse.json({ order: detail, reused }, { status: reused ? 200 : 201 });
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
