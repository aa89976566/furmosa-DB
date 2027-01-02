import { allowsExternalEffects } from '@/lib/external-effects';
import { recordLineShopCardPayment } from '@/lib/line/shop-card-payment-service';

import { isLineShopEcpaySandbox, isLineShopEcpaySandboxRequested } from '@/lib/payments/ecpay/config';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let ack = '0|Error';
  try {
    if (!isLineShopEcpaySandbox() && (isLineShopEcpaySandboxRequested() || !allowsExternalEffects({
      APP_ENV: process.env.APP_ENV,
      EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE,
    }))) return new Response('0|Disabled');
    const entries = [...new URLSearchParams(await request.text())];
    const fields = Object.fromEntries(entries);
    ack = entries.length === Object.keys(fields).length ? await recordLineShopCardPayment(fields) : '0|InvalidPayload';
  } catch {
    console.error('[line-shop/checkout] payment callback could not be recorded');
  }
  return new Response(ack, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
