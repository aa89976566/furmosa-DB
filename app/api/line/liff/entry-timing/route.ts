import { entryTimingSummary, maxTimingBytes } from '@/lib/line/preview-entry-clock';

// Bound the actual stream too. A proxy may remove Content-Length.
async function timingBody(request: Request) {
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d{1,2}$/.test(length) || Number(length) > maxTimingBytes)) return '';
  const reader = request.body?.getReader();
  if (!reader) return '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return length === null || String(text.length) === length ? text : '';
    if (text.length + value.length > maxTimingBytes) {
      void reader.cancel().catch(() => {});
      return '';
    }
    text += String.fromCharCode(...value);
  }
}

export async function POST(request: Request) {
  if (process.env.APP_ENV !== 'preview' || process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== 'codex/rf1216') return new Response(null, { status: 404 });

  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  // Some WebViews send a null Origin for a no-referrer POST. In that case
  // require explicit same-origin Fetch Metadata. Never accept conflicting signals.
  if ((site !== null && site !== 'same-origin') ||
      (origin === null || origin === 'null' ? site !== 'same-origin' : origin !== url.origin)) {
    return new Response(null, { status: 403 });
  }
  if (url.search || request.headers.get('content-type') !== 'application/json' || request.headers.has('content-encoding')) {
    return new Response(null, { status: 400 });
  }
  const summary = entryTimingSummary(await timingBody(request).catch(() => ''),
    request.headers.get('x-receipt-stop'), request.headers.get('x-receipt-first-byte'), request.headers.get('x-entry-view'));
  if (!summary) return new Response(null, { status: 400 });
  console.info(summary);
  return new Response(null, { status: 204 });
}
