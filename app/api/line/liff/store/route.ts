import { NextResponse } from 'next/server';
import { completeMissingLineCustomerStore } from '@/lib/line/liff-customer';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { idToken?: string; signupStore?: string };
    const idToken = body.idToken?.trim() ?? '';
    const signupStore = body.signupStore?.trim() ?? '';
    if (!idToken) {
      return NextResponse.json({ error: '缺少登入資訊，請從 LINE 重新開啟' }, { status: 400 });
    }
    if (!signupStore) {
      return NextResponse.json({ error: '請選擇換罐合作店家' }, { status: 400 });
    }
    const result = await completeMissingLineCustomerStore({ idToken, signupStore });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '無法儲存合作店家' },
      { status: 400 },
    );
  }
}
