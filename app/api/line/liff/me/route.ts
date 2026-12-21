import { NextResponse } from 'next/server';
import { getLineMemberDashboard, moreMemberPreorders } from '@/lib/line/liff-customer';
import { listActiveRewardsForLine } from '@/lib/line/reward-menu';
import { entryTimingHeader, entryTimingSummary } from '@/lib/line/preview-entry-clock';

export const dynamic = 'force-dynamic';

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
    const dashboard = await getLineMemberDashboard(idToken);
    if (dashboard.registered && process.env.APP_ENV === 'preview' && process.env.VERCEL_ENV === 'preview' &&
        process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216') {
      try {
        const summary = entryTimingSummary(req.headers.get(entryTimingHeader));
        if (summary) console.info(summary);
      } catch { /* Diagnostic data cannot affect the member response. */ }
    }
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
