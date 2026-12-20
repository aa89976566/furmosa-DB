import { NextResponse } from 'next/server';
import { requireRefillMerchantSession } from '@/lib/refill/auth-merchant';
import { markMissingContainer } from '@/lib/refill/merchant';
import { toRefillHttp } from '@/lib/refill/errors';
import { isPreviewCardRun } from '@/lib/payments/ecpay/config';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await requireRefillMerchantSession();
    const body = await req.json().catch(() => null) as { choice?: 'keep' | 'topup' } | null;
    if (!body || (body.choice !== 'keep' && body.choice !== 'topup')) {
      return NextResponse.json(
        { error: '請選擇「保留下次領取」或「線上補付」。' },
        { status: 400 },
      );
    }
    // Older POS tabs may still offer top-up while the card pilot only accepts first jars.
    if (body.choice === 'topup' && isPreviewCardRun()) {
      return NextResponse.json(
        { code: 'PREVIEW_ORDER_SCOPE', error: '測試環境未開放補款。請保留原預購，帶空罐領取。' },
        { status: 409 },
      );
    }
    const result = await markMissingContainer({
      orderId: params.id,
      merchantId: session.merchantId,
      actorId: session.merchantUserId,
      choice: body.choice,
    });
    return NextResponse.json(result);
  } catch (e) {
    const { status, body } = toRefillHttp(e);
    return NextResponse.json(body, { status });
  }
}
