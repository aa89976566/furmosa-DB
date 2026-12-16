import { NextResponse } from 'next/server';
import { getLiffIdIfConfigured } from '@/lib/line/liff-config';
import {
  handleEcpayCallback,
  parseEcpayFormBody,
} from '@/lib/refill/callback';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 瀏覽器返回只提供查單位置。回傳方式、付款代碼都不能當成入帳結果。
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
      const ids = [...url.searchParams.getAll('orderId'), ...url.searchParams.getAll('CustomField1')];
      if (ids.length === 1) orderId = ids[0];
    }
  } catch {
    console.error('[ecpay.return] 無法處理付款回傳');
  }

  const previewHost = process.env.VERCEL_BRANCH_URL;
  const appUrl = process.env.VERCEL_ENV === 'preview' &&
    previewHost && /^[a-z0-9-]+\.vercel\.app$/.test(previewHost)
    ? `https://${previewHost}`
    : process.env.VERCEL_ENV === 'preview'
      ? new URL(req.url).origin
      : (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '');
  // Only the opted-in, isolated test app may receive a Preview order reference.
  const testApp = process.env.ECPAY_PREVIEW_LIFF_ID?.trim();
  const previewLiff = process.env.APP_ENV === 'preview' &&
    process.env.ECPAY_PREVIEW_STAGE_ENABLED === 'true' &&
    testApp === '2011004252-lFGArUGj' &&
    process.env.LINE_LOGIN_CHANNEL_ID === '2011004252' &&
    process.env.LINE_LIFF_ID_REFILL === testApp ? testApp : null;
  const liffId = process.env.VERCEL_ENV === 'preview'
    ? previewLiff
    : getLiffIdIfConfigured('refill') ?? getLiffIdIfConfigured('register');
  const target = new URL(liffId
    ? `https://liff.line.me/${liffId}`
    : `${appUrl || new URL(req.url).origin}/liff/refill`);
  if (orderId && /^[a-zA-Z0-9_-]{1,128}$/.test(orderId)) target.searchParams.set('orderId', orderId);
  if (req.method === 'POST') target.searchParams.set('returnType', 'result');
  else if (!target.searchParams.has('orderId')) target.searchParams.set('returnType', 'back');

  return NextResponse.redirect(target, 303);
}

export async function GET(req: Request) {
  return handleReturn(req);
}

export async function POST(req: Request) {
  return handleReturn(req);
}
