import { NextResponse } from 'next/server';
import { requireRefillMerchantSession } from '@/lib/refill/auth-merchant';
import { completeRefillDelivery } from '@/lib/refill/merchant';
import { toRefillHttp } from '@/lib/refill/errors';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await requireRefillMerchantSession();
    const body = (await req.json().catch(() => null)) as {
      flavourId?: string;
      quantity?: number;
      substitutionConfirmed?: boolean;
      emptyJarConfirmed?: boolean;
      newSerial?: string;
    } | null;
    const result = await completeRefillDelivery({
      orderId: params.id,
      merchantId: session.merchantId,
      actorId: session.merchantUserId,
      flavourId: body?.flavourId ?? '',
      quantity: body?.quantity ?? 0,
      substitutionConfirmed: body?.substitutionConfirmed === true,
      emptyJarConfirmed: body?.emptyJarConfirmed === true,
      newSerialRaw: body?.newSerial ?? '',
    });
    return NextResponse.json(result);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
