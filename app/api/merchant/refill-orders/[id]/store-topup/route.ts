import { NextResponse } from 'next/server';
import { requireRefillMerchantSession } from '@/lib/refill/auth-merchant';
import { recordMerchantRefillTopup } from '@/lib/refill/merchant';
import { toRefillHttp } from '@/lib/refill/errors';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireRefillMerchantSession();
    const { action } = await request.json() as { action?: unknown };
    if (action !== 'reserve' && action !== 'confirm') {
      return NextResponse.json({ error: '請選擇代收或確認收款。' }, { status: 400 });
    }
    return NextResponse.json(await recordMerchantRefillTopup({
      orderId: (await params).id,
      merchantId: session.merchantId,
      actorId: session.merchantUserId,
      action,
    }));
  } catch (error) {
    const { status, body } = toRefillHttp(error);
    return NextResponse.json(body, { status });
  }
}
