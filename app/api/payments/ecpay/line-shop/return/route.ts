export const runtime = 'nodejs';

export function GET() {
  return new Response('請回到匠寵官方 LINE 查詢訂單。付款結果以銀行及綠界確認為準。', {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export function POST() {
  return GET();
}
