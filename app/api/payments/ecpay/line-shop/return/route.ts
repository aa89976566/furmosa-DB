import { readLineShopCardPaymentReturn } from '@/lib/line/shop-card-payment-service';
import { renderLineShopPaymentReturn, parseLineShopReturnForm } from '@/lib/line/shop-payment-return';
import { allowsExternalEffects } from '@/lib/external-effects';

import { isLineShopEcpaySandboxRequested } from '@/lib/payments/ecpay/config';

export const runtime = 'nodejs';

function response(state: 'pending' | 'confirmed' | 'review' = 'pending') {
  return renderLineShopPaymentReturn(state, !isLineShopEcpaySandboxRequested() && allowsExternalEffects({
    APP_ENV: process.env.APP_ENV, EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE,
  }));
}

export function GET() {
  // Cancellation/back navigation carries no proof; stay neutral.
  return response();
}

export async function POST(request: Request) {
  try {
    const params = await parseLineShopReturnForm(request);
    if (!params) return response();
    return response(await readLineShopCardPaymentReturn(params));
  } catch {
    // Network/DB problems must not create another payment or reveal details.
    return response();
  }
}
