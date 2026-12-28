import { NextResponse } from 'next/server';
import { getLineMemberDashboard, moreMemberPreorders, type MemberBalance } from '@/lib/line/liff-customer';
import { listActiveRewardsForLine } from '@/lib/line/reward-menu';
import { receiptEntryEnabled } from '@/lib/line/receipt-launch';

export const dynamic = 'force-dynamic';

function profilePreview() {
  return receiptEntryEnabled(process.env, process.env.LINE_LIFF_ID_REFILL?.trim() ?? '');
}

// Start the Preview function during the primary redirect. No login, DB or member read.
export function HEAD() {
  return new Response(null, { status: profilePreview() ? 204 : 404, headers: { 'Cache-Control': 'no-store' } });
}

async function progressiveProfile(idToken: string) {
  let send!: (balance: MemberBalance) => void;
  const first = new Promise<MemberBalance>(resolve => { send = resolve; });
  const complete = getLineMemberDashboard(idToken, send);
  // Keep the normal JSON/error response for guests and incomplete bindings.
  const balance = await Promise.race([first, complete.then(() => null)]);
  const headers = { 'Cache-Control': 'private, no-store, no-transform' };
  if (!balance) return NextResponse.json({ dashboard: await complete, rewards: [] }, { headers });
  const encoder = new TextEncoder();
  const line = (record: unknown) => encoder.encode(JSON.stringify(record) + '\n');
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    cancel() { cancelled = true; },
    start(controller) {
      controller.enqueue(line({ balance }));
      void complete.then(dashboard => {
        if (cancelled) return;
        controller.enqueue(line({ dashboard, rewards: [] }));
        controller.close();
      }).catch(() => controller.error(new Error('會員資料讀取中斷')));
    },
  });
  return new Response(stream, { headers: { ...headers, 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
}

export async function POST(req: Request) {
  try {
    const { idToken, ordersAfter, includeRewards } = (await req.json()) as {
      idToken?: string; ordersAfter?: string; includeRewards?: boolean;
    };
    if (!idToken?.trim()) {
      return NextResponse.json({ error: '缺少登入資訊' }, { status: 400 });
    }

    if (ordersAfter !== undefined) {
      return NextResponse.json(await moreMemberPreorders(idToken, ordersAfter));
    }
    if (includeRewards === false && req.headers.get('accept') === 'application/x-ndjson' && profilePreview()) {
      return await progressiveProfile(idToken);
    }
    const dashboard = await getLineMemberDashboard(idToken);
    // The points overview already includes issued coupons. Only load the
    // redemption catalogue for clients that need it, including older clients.
    const rewards = dashboard.registered && includeRewards !== false
      ? await listActiveRewardsForLine()
      : [];

    return NextResponse.json({ dashboard, rewards });
  } catch (e) {
    const message = e instanceof Error ? e.message : '讀取失敗';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
