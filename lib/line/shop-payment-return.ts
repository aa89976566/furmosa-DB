import type { LineShopPaymentReturnState } from './shop-card-payment';

const MAX_RETURN_BYTES = 16 * 1024;
const RETURN_CHAT_URL = 'https://line.me/R/oaMessage/%40furmosa';

export async function parseLineShopReturnForm(request: Request): Promise<Record<string, string> | null> {
  const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded' || !request.body) return null;
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_RETURN_BYTES)) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RETURN_BYTES) { await reader.cancel(); return null; }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } catch { return null; }
  finally { reader.releaseLock(); }
  const entries = [...new URLSearchParams(body)];
  if (entries.length === 0 || entries.length > 100 ||
      new Set(entries.map(([name]) => name.toLowerCase())).size !== entries.length) return null;
  return Object.fromEntries(entries);
}

export function renderLineShopPaymentReturn(state: LineShopPaymentReturnState, officialChat: boolean): Response {
  const copy = {
    pending: { heading: '付款結果確認中', detail: '目前尚未取得已核實的付款結果。若你已完成刷卡，請勿重複付款；回到原 LINE 對話等待通知或查詢。' },
    confirmed: { heading: '付款已確認', detail: '已核對付款結果與匠寵訂單。請回 LINE 查看通知及後續出貨進度。' },
    review: { heading: '付款需人工確認', detail: '付款與訂單狀態需要進一步核對。請勿再次付款，請回原 LINE 對話聯繫客服。' },
  }[state];
  // Fixed brand URL only in production; non-production must not send testers to the live OA.
  const action = officialChat
    ? '<a class="action" href="' + RETURN_CHAT_URL + '">回到 LINE 查看訂單</a>'
    : '<p class="note">請關閉此頁，返回原測試 LINE 對話。</p>';
  const html = '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>匠寵｜付款結果</title><style>body{font:1rem/1.6 system-ui,sans-serif;max-width:30rem;margin:10vh auto;padding:1.5rem;color:#25231f;background:#fff}h1{font-size:1.55rem;line-height:1.3;margin:1.2rem 0}p{margin:0 0 1.5rem}.brand{font-weight:800;letter-spacing:.04em}.action{display:block;text-align:center;border-radius:.5rem;background:#ffd84d;color:inherit;padding:.9rem 1rem;font-weight:bold;text-decoration:none}.action:focus-visible{outline:2px solid #25231f;outline-offset:3px}.note{font-weight:bold}</style><main><div class="brand">FURMOSA 匠寵</div><h1>' + copy.heading + '</h1><p>' + copy.detail + '</p>' + action + '</main></html>';
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  } });
}
