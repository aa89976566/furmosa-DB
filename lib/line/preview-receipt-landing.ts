import { receiptAsset, receiptEntryEnabled } from './receipt-launch';
import { refillReturn } from './refill-return';

declare const __RF_PREVIEW_RECEIPT_SOURCE__: string | undefined;

function primaryScript() {
  // The first document can initialize immediately while modulepreload warms
  // the cache for the separate, authenticated receipt document.
  if (typeof __RF_PREVIEW_RECEIPT_SOURCE__ === 'string') {
    return '<script type="module" async data-refill-primary>' + __RF_PREVIEW_RECEIPT_SOURCE__ + '</script>';
  }
  return '<script type="module" async fetchpriority="high" src="' + receiptAsset + '" data-refill-primary></script>';
}

// Only LINE's first document. The SDK reads the untouched URL and performs
// the redirect. Neither this page nor its retry link contains identity data.
export function previewReceiptLanding(req: Request, env: Readonly<Record<string, string | undefined>>) {
  const liffId = env.LINE_LIFF_ID_REFILL?.trim() || env.LINE_LIFF_ID?.trim() || '';
  if (!receiptEntryEnabled(env, liffId) || req.method !== 'GET') return null;
  const headers = req.headers;
  const dest = headers.get('sec-fetch-dest');
  if ((dest && dest !== 'document') || headers.has('rsc') || headers.has('next-router-state-tree') ||
      headers.has('next-router-prefetch') || headers.has('next-router-segment-prefetch') ||
      /prefetch/i.test((headers.get('purpose') ?? '') + (headers.get('sec-purpose') ?? ''))) return null;
  const url = new URL(req.url);
  if (url.pathname !== '/liff/refill' && url.pathname !== '/liff/refill/') return null;
  const query = url.searchParams;
  // Leave login callbacks, ambiguous orders, store and payment links to the
  // existing handler. Only a plain, single receipt state takes this path.
  if (Array.from(query.keys()).length !== 1 ||
      !/^(?:\/?\?)?orderId=[a-zA-Z0-9_-]{1,128}$/.test(query.get('liff.state') ?? '')) return null;
  const { orderId } = refillReturn(query);
  if (!orderId) return null;
  const retry = '/liff/refill?orderId=' + encodeURIComponent(orderId);
  return new Response(`<!doctype html><html lang="zh-Hant"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>匠寵換罐預購</title>
<link rel="preconnect" href="https://api.line.me" crossorigin>
<link rel="modulepreload" href="${receiptAsset}" fetchpriority="low">
${primaryScript()}
<style>body{margin:0;background:#fffaf0;color:#17345f;font:16px/1.6 system-ui,sans-serif}
main{max-width:26rem;margin:auto;padding:24px 16px}b{color:#2368b5;font-size:12px;letter-spacing:2px}
h1{font-size:24px;margin:6px 0 24px}h1:after{content:"";display:block;width:96px;height:8px;background:#ffd84d;border-radius:4px;margin-top:12px}
a{color:#2368b5;font-weight:bold;animation:wait 7s step-end} @keyframes wait{from{visibility:hidden}to{visibility:visible}}</style>
</head><body><main><b>FURMOSA 匠寵</b><h1>換罐預購</h1>
<p role="status">正在開啟領取紀錄…</p><a href="${retry}">重新開啟原單</a></main></body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'Link': '<' + receiptAsset + '>; rel=modulepreload; as=script',
    },
  });
}
