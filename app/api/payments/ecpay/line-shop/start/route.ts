import { randomBytes } from 'node:crypto';
import { findLineShopPaymentByLink, startLineShopCardPayment } from '@/lib/line/shop-card-payment-service';
import { isLineShopEcpaySandbox } from '@/lib/payments/ecpay/config';

export const runtime = 'nodejs';

function escape(value: string) {
  const chars: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, char => chars[char]);
}

function page(title: string, body: string, status = 200, nonce?: string) {
  const paymentOrigin = nonce && isLineShopEcpaySandbox()
    ? 'https://payment-stage.ecpay.com.tw'
    : 'https://payment.ecpay.com.tw';
  return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>匠寵付款</title><style>body{font:1rem system-ui;max-width:30rem;margin:10vh auto;padding:1.5rem;color:#25231f}button{border:0;border-radius:.5rem;background:#ffd84d;color:inherit;padding:.9rem 1rem;font:inherit;font-weight:bold}</style><main><h1>${title}</h1>${body}</main></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${paymentOrigin}${nonce ? `; script-src 'nonce-${nonce}'` : ''}`,
    },
  });
}

function unavailable() {
  return page('無法開啟付款', '<p>請回到匠寵 LINE 查詢訂單，或聯繫客服。</p>', 404);
}

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token') ?? '';
  const payment = await findLineShopPaymentByLink(token);
  if (!payment || !['ready', 'card_open'].includes(payment.status) || payment.expiresAt <= new Date() ||
      payment.order.paymentStatus !== 'unpaid') return unavailable();
  return page('匠寵訂單付款', `<p>應付 NT$${payment.amount.toLocaleString('zh-TW')}</p>
    <form method="post" action="/api/payments/ecpay/line-shop/start"><input type="hidden" name="token" value="${escape(token)}">
    <button>前往綠界付款</button></form>`);
}

export async function POST(request: Request) {
  const data = await request.formData();
  const token = data.get('token');
  if (typeof token !== 'string') return unavailable();
  const checkout = await startLineShopCardPayment(token);
  if (!checkout) return unavailable();
  const fields = Object.entries(checkout.fields).map(([name, value]) =>
    `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('');
  const nonce = randomBytes(18).toString('base64');
  return page('前往綠界付款', `<form id="payment" action="${escape(checkout.paymentUrl)}" method="post">${fields}
    <button>繼續付款</button></form><script nonce="${nonce}">document.getElementById('payment').submit()</script>`, 200, nonce);
}
