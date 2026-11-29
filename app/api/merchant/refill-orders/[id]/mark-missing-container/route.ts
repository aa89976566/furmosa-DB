import { NextResponse } from 'next/server';
import { requireRefillMerchantSession } from '@/lib/refill/auth-merchant';
import { markMissingContainer } from '@/lib/refill/merchant';
import { toRefillHttp } from '@/lib/refill/errors';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await requireRefillMerchantSession();
    const body = (await req.json()) as { choice?: unknown; reason?: unknown };
    if (body.choice !== 'keep' && body.choice !== 'topup') {
      return NextResponse.json(
        { error: '請選擇「保留下次領取」或「線上補付」。' },
        { status: 400 },
      );
    }
    const { reason } = body;
    if (reason !== undefined && reason !== 'not_brought' && reason !== 'not_eligible') {
      return NextResponse.json({ error: '請選擇未帶空罐或空罐驗收不符。' }, { status: 400 });
    }
    const result = await markMissingContainer({
      orderId: params.id,
      merchantId: session.merchantId,
      actorId: session.merchantUserId,
      choice: body.choice,
      reason,
    });
    return NextResponse.json(result);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
