import { NextResponse } from 'next/server';
import {
  completeMissingLineCustomerStore,
  LineCustomerInputError,
} from '@/lib/line/liff-customer';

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
    if (error instanceof LineCustomerInputError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof Error && /IdToken expired/i.test(error.message)) {
      return NextResponse.json({ error: 'IdToken expired.' }, { status: 401 });
    }
    console.error('[line.liff.store] unexpected store binding failure', error);
    return NextResponse.json(
      { error: '無法儲存合作店家，請稍後再試' },
      { status: 500 },
    );
  }
}
