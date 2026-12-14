import { NextResponse } from 'next/server';
import { getLineMemberOverview } from '@/lib/line/liff-customer';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function POST(req: Request) {
  try {
    const { idToken } = (await req.json()) as { idToken?: string };
    if (typeof idToken !== 'string' || !idToken.trim()) {
      return NextResponse.json({ error: '缺少登入資訊' }, { status: 400, headers });
    }
    return NextResponse.json(await getLineMemberOverview(idToken), { headers });
  } catch (e) {
    if (e instanceof Error && /IdToken expired/i.test(e.message)) {
      return NextResponse.json({ error: 'IdToken expired.' }, { status: 401, headers });
    }
    return NextResponse.json({ error: '無法讀取會員資料，請重新登入或聯絡客服。' }, { status: 400, headers });
  }
}
