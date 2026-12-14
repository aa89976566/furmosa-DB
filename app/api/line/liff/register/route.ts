import { NextResponse } from 'next/server';
import { LineCustomerInputError, registerOrUpdateLineCustomer } from '@/lib/line/liff-customer';
import { runAfterReply } from '@/lib/line/defer';
import { buildMainMenuMessages } from '@/lib/line/flex-menu';
import { buildEnterCodePromptMessages } from '@/lib/line/flex-hubs';
import { pushLineMessages } from '@/lib/line/push';
import type { PetSpeciesCode } from '@/lib/customers/pet-fields';
import { PET_SPECIES_CODES } from '@/lib/customers/pet-fields';
import { isSignupStoreId } from '@/lib/stores/signup-stores';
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
      return NextResponse.json({ error: '請選擇有效的合作店家' }, { status: 400 });
    }

    const result = await registerOrUpdateLineCustomer({
      idToken,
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

    if (result.isNew || nextIntent === 'enter_code') {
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
      message: result.isNew ? '註冊完成！之後直接傳 8 位序號就能存罐入帳。' : '資料已更新。',
    });
    const session = await createRefillLineSession(idToken, result);
    if (session) {
      response.cookies.set(
        REFILL_LINE_SESSION_COOKIE,
        session.token,
        refillLineSessionCookieOptions(session.maxAge),
      );
    }
    return response;
  } catch (e) {
    if (e instanceof Error && /IdToken expired/i.test(e.message)) {
      return NextResponse.json({ error: 'IdToken expired.' }, { status: 401 });
    }
    const message = e instanceof LineCustomerInputError ? e.message : '無法完成會員登記，請重新登入或聯絡客服。';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
