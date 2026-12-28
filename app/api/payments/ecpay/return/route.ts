import { NextResponse } from 'next/server';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import {
  handleEcpayCallback,
  parseEcpayFormBody,
} from '@/lib/refill/callback';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 顧客瀏覽器導回。可帶 CustomField1（refillOrderId）導向 LIFF 成功頁。
 * 仍會嘗試處理 callback（冪等），但付款真相以 server callback 為準。
 */
async function handleReturn(req: Request) {
  let orderId: string | null = null;
  try {
    if (req.method === 'POST') {
      const raw = await req.text();
      const params = parseEcpayFormBody(raw);
      orderId = params.CustomField1 || null;
      await handleEcpayCallback(params);
    } else {
      const url = new URL(req.url);
      orderId = url.searchParams.get('orderId') || url.searchParams.get('CustomField1');
    }
  } catch (e) {
    console.error('[ecpay.return]', e);
  }

  const previewHost = process.env.VERCEL_BRANCH_URL;
  const appUrl = process.env.VERCEL_ENV === 'preview' &&
    previewHost && /^[a-z0-9-]+\.vercel\.app$/.test(previewHost)
    ? `https://${previewHost}`
    : process.env.VERCEL_ENV === 'preview'
      ? new URL(req.url).origin
      : (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '');
  const liffId = process.env.VERCEL_ENV === 'preview'
    ? null
    : getLiffIdIfConfigured('refill') ?? getLiffIdIfConfigured('register');
  const target = new URL(liffId
    ? `https://liff.line.me/${liffId}`
    : `${appUrl || new URL(req.url).origin}/liff/refill`);
  if (orderId) target.searchParams.set('orderId', orderId);
  target.searchParams.set('paid', '1');

  return NextResponse.redirect(target, 303);
}

export async function GET(req: Request) {
  return handleReturn(req);
}

export async function POST(req: Request) {
  return handleReturn(req);
}
