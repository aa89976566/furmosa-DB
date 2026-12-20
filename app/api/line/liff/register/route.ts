import { NextResponse } from 'next/server';
import { registerOrUpdateLineCustomer } from '@/lib/line/liff-customer';
import { runAfterReply } from '@/lib/line/defer';
import { buildMainMenuMessages } from '@/lib/line/flex-menu';
import { buildEnterCodePromptMessages } from '@/lib/line/flex-hubs';
import { pushLineMessages } from '@/lib/line/push';
import type { PetSpeciesCode } from '@/lib/customers/pet-fields';
import { PET_SPECIES_CODES } from '@/lib/customers/pet-fields';
import { isSignupStoreId, SignupStoreUnavailableError } from '@/lib/stores/signup-stores';
import {
  createRefillLineSession,
  REFILL_LINE_SESSION_COOKIE,
  refillLineSessionCookieOptions,
} from '@/lib/refill/line-session';

export const dynamic = 'force-dynamic';

type Body = {
  idToken?: string;
  name?: string;
  phone?: string | null;
  petSpecies?: string;
  petSpeciesOther?: string | null;
  petName?: string;
  signupStore?: string;
  next?: string;
};

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Body;
    const idToken = body.idToken?.trim();
    const nextIntent = body.next === 'enter_code' ? 'enter_code' : null;
    if (!idToken) {
      return NextResponse.json({ error: '缺少登入資訊，請從 LINE 重新開啟' }, { status: 400 });
    }

    const rawSpecies = (body.petSpecies ?? '').trim().toLowerCase();
    const petSpecies =
      rawSpecies && PET_SPECIES_CODES.includes(rawSpecies as PetSpeciesCode)
        ? (rawSpecies as PetSpeciesCode)
        : null;
    const signupStore = (body.signupStore ?? '').trim();
    if (!signupStore || !(await isSignupStoreId(signupStore))) {
      return NextResponse.json({ error: '請重新載入後再選擇有效的合作店家。' }, { status: 400 });
    }

    const result = await registerOrUpdateLineCustomer({
      idToken,
      registerOnly: true,
      name: String(body.name ?? ''),
      phone: body.phone ?? null,
      petSpecies,
      petSpeciesOther: petSpecies === 'other' ? (body.petSpeciesOther?.trim() || null) : null,
      petName: (body.petName ?? '').trim() || null,
      signupStore,
      petBreed: null,
      petAgeYears: null,
      petBirthday: null,
    });

    const resumeInLiff = body.next === 'profile' || body.next === 'refill' || body.next === 'savings';
    if (result.isNew && !resumeInLiff) {
      const followupMessages =
        nextIntent === 'enter_code'
          ? buildEnterCodePromptMessages()
          : buildMainMenuMessages({
              registered: true,
              body: '加入完成！已經幫你把 LINE 和匠寵會員連在一起了。想先去哪裡？',
            });
      runAfterReply(
        pushLineMessages(
          result.lineUserId,
          followupMessages,
          { expand: false },
        ).then((pushResult) => {
          if (!pushResult.ok && !pushResult.skipped) {
            console.error('[line/liff/register] welcome menu push failed', pushResult.error);
          }
        }),
      );
    }

    const response = NextResponse.json({
      ok: true,
      isNew: result.isNew,
      message: result.isNew ? '註冊完成！' : '您已是匠寵會員。',
    });
    response.cookies.set(
      REFILL_LINE_SESSION_COOKIE,
      await createRefillLineSession(idToken, result.lineUserId),
      refillLineSessionCookieOptions(),
    );
    return response;
  } catch (e) {
    if (e instanceof Error && /Id\s*Token (?:has )?expired/i.test(e.message)) {
      return NextResponse.json({ error: 'LINE 登入已過期，請重新連線。' }, { status: 401 });
    }
    if (e instanceof SignupStoreUnavailableError || (e instanceof Error && e.message === '請填寫您的稱呼')) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    return NextResponse.json({ error: '目前無法確認註冊結果，請重新讀取會員資料。' }, { status: 500 });
  }
}
