import { randomBytes } from 'node:crypto';
import { findLineShopPaymentByLink, startLineShopCardPayment } from '@/lib/line/shop-card-payment-service';

import { isLineShopEcpaySandbox, isLineShopEcpaySandboxRequested } from '@/lib/payments/ecpay/config';

export const runtime = 'nodejs';

function escape(value: string) {
  const chars: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return value.replace(/[&<>"']/g, char => chars[char]);
}

function page(title: string, body: string, status = 200, nonce?: string) {
  return new Response(`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>匠寵付款</title><style>body{font:1rem system-ui;max-width:30rem;margin:10vh auto;padding:1.5rem;color:#25231f}button{border:0;border-radius:.5rem;background:#ffd84d;color:inherit;padding:.9rem 1rem;font:inherit;font-weight:bold}</style><main><h1>${title}</h1>${body}</main></html>`, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${isLineShopEcpaySandbox() ? 'https://payment-stage.ecpay.com.tw' : isLineShopEcpaySandboxRequested() ? '' : 'https://payment.ecpay.com.tw'}${nonce ? `; script-src 'nonce-${nonce}'` : ''}`,
    },
  });
}

function unavailable() {
  return page('無法開啟付款', '<p>請回到匠寵 LINE 查詢訂單，或聯繫客服。</p>', 404);
}

// A slow gateway leaves the submitting document interactive. Guard both the
// automatic transition and manual taps, including restoration from history.
function submitOnce(nonce: string, automatic: boolean) {
  return `<script nonce="${nonce}">
    (() => {
      const form = document.querySelector('main form');
      const button = form.querySelector('button');
      let submitted = false;
      form.addEventListener('submit', event => {
        if (submitted) {
          event.preventDefault();
          return;
        }
        submitted = true;
        button.disabled = true;
        button.textContent = '正在連線，請稍候…';
      });
      window.addEventListener('pageshow', event => {
        if (!event.persisted || !submitted) return;
        button.disabled = true;
        button.textContent = '已送出，請回 LINE 查詢訂單';
      });
      if (!${automatic}) return;
      const open = () => {
        if (submitted || document.prerendering || document.visibilityState !== 'visible') return;
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else button.click();
      };
      document.addEventListener('visibilitychange', open);
      document.addEventListener('prerenderingchange', open);
      open();
    })();
  </script>`;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const token = params.get('token') ?? '';
  const payment = await findLineShopPaymentByLink(token);
  if (!payment || payment.expiresAt <= new Date()) return unavailable();
  if (payment.status === 'paid' && payment.order.paymentStatus === 'paid') {
    return page('這筆訂單已付款', '<p>請回到匠寵 LINE 查看付款通知。</p>');
  }
  if (!['ready', 'card_open'].includes(payment.status) || payment.order.paymentStatus !== 'unpaid') return unavailable();
  const nonce = randomBytes(18).toString('base64');
  return page('匠寵訂單付款', `<p>應付 NT$${payment.amount.toLocaleString('zh-TW')}</p>
    <form id="open-checkout" method="post" action="/api/payments/ecpay/line-shop/start">
    <input type="hidden" name="token" value="${escape(token)}"><button>前往綠界付款</button></form>
    ${submitOnce(nonce, params.get('go') === '1')}`, 200, nonce);
}

export async function POST(request: Request) {
  const data = await request.formData();
  const token = data.get('token');
  if (typeof token !== 'string') return unavailable();
  const checkout = await startLineShopCardPayment(token);
  if (!checkout) return unavailable();
  if (checkout.kind === 'paid') return page('這筆訂單已付款', '<p>請回到匠寵 LINE 查看付款通知。</p>');
  if (checkout.kind === 'pending') {
    const nonce = randomBytes(18).toString('base64');
    return page('確認上一筆付款中', `<p>已保留原訂單。若你已完成刷卡，請等候 LINE 通知。若尚未刷卡，可稍後再查詢。</p>
      <form method="post" action="/api/payments/ecpay/line-shop/start">
      <input type="hidden" name="token" value="${escape(token)}"><button>查詢並接續付款</button></form>${submitOnce(nonce, false)}`, 200, nonce);
  }
  const fields = Object.entries(checkout.form.fields).map(([name, value]) =>
    `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join('');
  const nonce = randomBytes(18).toString('base64');
  return page('前往綠界付款', `<form id="payment" action="${escape(checkout.form.paymentUrl)}" method="post">${fields}
    <button>繼續付款</button></form>${submitOnce(nonce, true)}`, 200, nonce);
}
