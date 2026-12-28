import { directReceipt, receiptAsset, receiptEntryEnabled } from './receipt-launch';
import { refillReturn } from './refill-return';
import { profileEntry } from './profile-launch';

declare const __RF_EDGE_STARTER__: string | undefined;
declare const __RF_PROFILE_STARTER__: string | undefined;

// Neither the regular redirect nor the direct document includes personal data.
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
  if (profileEntry(query) === 'primary' && typeof __RF_PROFILE_STARTER__ === 'string') {
    // Nothing to hydrate or fetch here. The SDK performs its required redirect.
    console.info('rf1216-document profile-primary');
    return new Response(`<!doctype html><html lang="zh-Hant"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>匠寵會員中心</title><link rel="preconnect" href="https://api.line.me" crossorigin>
<style>body{margin:0;background:#fffaf0;color:#17345f;font:16px/1.6 system-ui,sans-serif}
main{max-width:26rem;margin:auto;padding:24px 16px}b{color:#2368b5;font-size:12px;letter-spacing:2px}
h1{font-size:24px;margin:6px 0 24px}h1:after{content:"";display:block;width:96px;height:8px;background:#ffd84d;border-radius:4px;margin-top:12px}
a{color:#2368b5;font-weight:bold;animation:wait 12s step-end}@keyframes wait{from{visibility:hidden}to{visibility:visible}}</style>
</head><body><main><b>FURMOSA 匠寵</b><h1>會員中心</h1><p role="status" id="profile-connecting">正在連接 LINE…</p>
<a href="/liff/refill?view=profile">重新開啟會員中心</a></main>
<script data-profile-primary="1">${__RF_PROFILE_STARTER__}</script></body></html>`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer', 'Link': '<https://api.line.me>; rel=preconnect; crossorigin' },
    });
  }
  if (directReceipt(query) && typeof __RF_EDGE_STARTER__ === 'string') {
    console.info('rf1216-document receipt');
    return collectedDocument(__RF_EDGE_STARTER__, env.VERCEL_GIT_COMMIT_SHA?.slice(0,7));
  }
  // Leave login callbacks, ambiguous orders, store and payment links to the
  // existing handler. Only a plain, single receipt state takes this path.
  if (Array.from(query.keys()).length !== 1 ||
      !/^(?:\/?\?)?orderId=[a-zA-Z0-9_-]{1,128}(?:&previewRun=[a-f0-9]{8})?$/.test(query.get('liff.state') ?? '')) return null;
  const { orderId } = refillReturn(query);
  if (!orderId) return null;
  const retry = '/liff/refill?orderId=' + encodeURIComponent(orderId);
  const build = /&previewRun=([a-f0-9]{8})$/.exec(query.get('liff.state') ?? '')?.[1] ?? '';
  // Only tagged test cards carry the build-time starter on both documents.
  // LINE still owns the redirect. The primary document never reads an order.
  const inline = build && typeof __RF_EDGE_STARTER__ === 'string' ? __RF_EDGE_STARTER__ : '';
  console.info('rf1216-document redirect');
  return new Response(`<!doctype html><html lang="zh-Hant"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>匠寵換罐預購</title>
<link rel="preconnect" href="https://api.line.me" crossorigin>
${inline ? '' : `<script type="module" async fetchpriority="high" src="${receiptAsset}" data-refill-primary="${build}"></script>`}
<style>body{margin:0;background:#fffaf0;color:#17345f;font:16px/1.6 system-ui,sans-serif}
main{max-width:26rem;margin:auto;padding:24px 16px}b{color:#2368b5;font-size:12px;letter-spacing:2px}
h1{font-size:24px;margin:6px 0 24px}h1:after{content:"";display:block;width:96px;height:8px;background:#ffd84d;border-radius:4px;margin-top:12px}
a{color:#2368b5;font-weight:bold;animation:wait 15s step-end} @keyframes wait{from{visibility:hidden}to{visibility:visible}}</style>
</head><body><main><b>FURMOSA 匠寵</b><h1>換罐預購</h1>
<p role="status">正在連接 LINE，請稍候，不用再點。</p><a href="${retry}">重新開啟原單</a></main>
${inline ? `<script data-refill-primary="${build}">${inline}</script>` : ''}</body></html>`, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'Link': inline ? '<https://api.line.me>; rel=preconnect; crossorigin' :
        '<' + receiptAsset + '>; rel=modulepreload; as=script',
    },
  });
}

// Serve the existing receipt URL without the rest of the checkout application.
// The only executable content is a public build artifact. No request values
// enter the markup. Data stays behind the member-authenticated order read.
function collectedDocument(starter: string, version?: string) {
  const build = version && /^[a-f0-9]{7}$/.test(version) ? version : 'preview';
  return new Response(`<!doctype html><html lang="zh-Hant"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>匠寵換罐預購</title><link rel="preconnect" href="https://api.line.me" crossorigin>
<style>
body{margin:0;color:#173f78;background:#faf9f7;font:16px/1.5 system-ui,sans-serif}
main{max-width:26rem;margin:auto;background:#fffaf0;min-height:100vh;padding:24px 16px}
header{color:#2368b5;font-size:12px;letter-spacing:2px;font-weight:600}
h1,h2,p,dl,dd{margin:0}h1,h2{font-size:24px}h1{margin:8px 0 24px;color:#17345f}
h1:after{content:"";display:block;width:96px;height:8px;background:#ffd84d;border-radius:4px;margin-top:12px}
section{padding:20px;border:2px solid #87b7f4;border-radius:24px;background:white;box-shadow:6px 6px #ffd447}
section p,#points{background:#fff4c4;padding:16px;border-radius:16px;margin:16px 0;font-size:14px}
strong{display:block;font-size:18px;margin-top:4px}dl div{display:flex;gap:12px;justify-content:space-between;
padding:10px 0;border-bottom:1px solid #d5e6fc;font-size:14px}
dt{flex:none;color:#466fa5}dd{text-align:right;font-weight:700;overflow-wrap:anywhere}
small{display:block;color:#536c92;font-size:12px;margin-top:8px}#points{margin-top:24px;font-weight:bold}
#status[data-loading]::before{content:"";display:inline-block;width:14px;height:14px;vertical-align:-3px;
margin-right:10px;border:3px solid #d5e6fc;border-top-color:#2368b5;border-radius:50%}
@media(prefers-reduced-motion:no-preference){#status[data-loading]::before{animation:spin 1s linear infinite}}
@keyframes spin{to{transform:rotate(360deg)}}
a:not([hidden]){display:block;margin:18px 0;padding:13px;border:1px solid #87b7f4;
border-radius:16px;background:white;font-weight:bold;text-align:center;text-decoration:none;color:#173f78}
</style></head><body><main>
<header>FURMOSA 匠寵</header><h1>換罐預購</h1>
<p id="status" role="status" data-loading>正在確認 LINE 身分…</p>
<section id="receipt" hidden><h2></h2><p>取貨店家<strong></strong></p><dl></dl><small id="clock" role="status" data-build="${build}"></small></section>
<p id="points" hidden></p><a id="profile" hidden></a>
<a id="retry" hidden>重新開啟原單</a>
<noscript>請回到 LINE，使用支援 JavaScript 的瀏覽器開啟。</noscript>
</main><script data-receipt-document="1">${starter}</script></body></html>`, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control':'private, no-store',
      'Link':'<https://api.line.me>; rel=preconnect; crossorigin',
      'Referrer-Policy':'no-referrer', 'X-Robots-Tag':'noindex, nofollow' },
  });
}
