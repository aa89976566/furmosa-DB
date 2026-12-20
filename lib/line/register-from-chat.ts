import { showClubMenu } from './club-switch';
import { runAfterReply } from './defer';
import { createLineCustomerRecord } from '@/lib/customers/create-customer';
import { resolvePetSpeciesLabel, type PetSpeciesCode } from '@/lib/customers/pet-fields';
import { ensureJarExchangeService } from '@/lib/jar-exchange/services';
import { findCustomerByLineUserId } from '@/lib/line/bind-customer';
import { resolveLineMemberContext } from '@/lib/line/member-context';
import {
  clearLineChatSession,
  getLineChatSession,
  isRegisterSessionExpired,
  parseRegisterDraft,
  upsertLineChatSession,
  type RegisterDraft,
} from '@/lib/line/chat-session';
import {
  buildSpeciesPickerMessages,
  buildRegisterConfirmMessages,
  buildStorePickerMessages,
} from '@/lib/line/flex-menu';
import { buildEnterCodePromptMessages, buildJarStartMessages, buildRegisterGateMessages, buildWorldHubMessages } from '@/lib/line/flex-hubs';
import { getLiffUrlIfConfigured } from '@/lib/line/liff-config';
import {
  LINE_BTN,
  LINE_PET_NAME_PROMPT,
  LINE_REGISTER_INTRO,
  LINE_REGISTER_PHONE_PROMPT,
  resolveSignupStoreLabel,
} from '@/lib/line/line-copy';
import {
  buildPostBindPointsHint,
  formatGroomingCouponDiscountForStore,
  GROOMING_COUPON_POINTS,
} from '@/lib/coupons/constants';
import { isSignupStoreId, listSignupStores, SignupStoreUnavailableError } from '@/lib/stores/signup-stores';
import type { PartnerStoreView } from '@/lib/stores/partner-stores';
import { replyLineMessage, replyLineText } from '@/lib/line/reply';
import { replyMenuHub } from '@/lib/line/reply-menu';
import {
  isRegisterStepPromptOnCooldown,
  markRegisterStepPrompt,
} from '@/lib/line/register-step-throttle';
import { prisma } from '@/lib/prisma';
import { PET_SPECIES_CODES } from '@/lib/customers/pet-fields';
import type { RegisterResumeAfter } from '@/lib/line/chat-session';
import { JAR_ENTER_HINT_REGISTERED } from '@/lib/line/brand-worlds';
import { pauseJibaUnboxStoreConfirm } from '@/lib/line/campaigns/jiba-unbox/flow';
import { isRegisterNavLeaveText } from '@/lib/line/session-leave';

export { isRegisterNavLeaveText };

const SKIP_RE = /^(略過|跳过|skip|不填|沒有|没有|不知道)$/i;
const CANCEL_RE = /^(取消|cancel|退出)$/i;

/** 開戶「選店家」步驟：取消結束；其餘文字重送合作店按鈕（不可清 session 以免被開箱搶） */
export function registerStoreStepAction(text: string): 'cancel' | 'reprompt' {
  if (CANCEL_RE.test(text.trim())) return 'cancel';
  return 'reprompt';
}

function normalizeStoreInput(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\s　·・．.，,、()（）\-_/]/g, '')
    .toLowerCase();
}

export function resolveTypedSignupStoreFromStores(
  input: string,
  stores: Array<Pick<PartnerStoreView, 'slug' | 'name'>>,
): string | null {
  const normalized = normalizeStoreInput(input);
  if (!normalized) return null;

  const exact = stores.find(
    (store) =>
      normalizeStoreInput(store.name) === normalized ||
      normalizeStoreInput(store.slug) === normalized,
  );
  if (exact) return exact.slug;

  // 常見輸入會省略「寵物美容／寵物美學／店」，僅在結果唯一時接受。
  const simplified = normalized.replace(/寵物美容|寵物美學|美容|美學|店/g, '');
  if (!simplified) return null;
  const candidates = stores.filter((store) => {
    const storeName = normalizeStoreInput(store.name).replace(
      /寵物美容|寵物美學|美容|美學|店/g,
      '',
    );
    return storeName === simplified;
  });
  return candidates.length === 1 ? candidates[0]!.slug : null;
}

type ChatRegisterDraft = RegisterDraft & { signupStoreName?: string };

async function resolveTypedSignupStore(input: string) {
  const stores = await listSignupStores();
  const slug = resolveTypedSignupStoreFromStores(input, stores);
  return stores.find(store => store.slug === slug);
}

async function askForSignupStore(replyToken: string, lineUserId: string, draft: ChatRegisterDraft) {
  delete draft.signupStore;
  delete draft.signupStoreName;
  await upsertLineChatSession(lineUserId, 'register', 'store', draft);
  await replyLineMessage(replyToken, await buildStorePickerMessages());
}

async function acceptSignupStore(replyToken: string, lineUserId: string, draft: ChatRegisterDraft, store: PartnerStoreView) {
  draft.signupStore = store.slug;
  draft.signupStoreName = store.name;
  if (draft.petName && draft.petSpecies) {
    await upsertLineChatSession(lineUserId, 'register', 'confirm', draft);
    await replyLineMessage(replyToken, buildRegisterConfirmMessages(formatRegisterSummary(draft)));
    return;
  }
  await upsertLineChatSession(lineUserId, 'register', 'pet_name', draft);
  await replyLineText(replyToken, LINE_PET_NAME_PROMPT);
}

async function getActiveRegisterSession(lineUserId: string) {
  const session = await getLineChatSession(lineUserId);
  if (session?.flow !== 'register') return null;
  if (isRegisterSessionExpired(session)) {
    await clearLineChatSession(lineUserId);
    return null;
  }
  return session;
}

/** 同一步驟 24 小時內只提示一次；冷卻中則靜默不回复 */
async function replyRegisterStepPromptOnce(
  replyToken: string,
  lineUserId: string,
  step: string,
  draft: RegisterDraft,
  message: string,
): Promise<void> {
  if (isRegisterStepPromptOnCooldown(draft, step)) return;
  const updated = markRegisterStepPrompt(draft, step);
  await upsertLineChatSession(lineUserId, 'register', step, updated);
  await replyLineText(replyToken, message);
}

/**
 * 開戶：主人（暱稱／手機／店）→ 毛孩 → 完成
 * resumeAfter=enter_code：完成後自動回到「輸入序號」提示，不必再按一次。
 */
export async function startRegisterFlow(
  replyToken: string,
  lineUserId: string,
  opts?: { resumeAfter?: RegisterResumeAfter | null },
) {
  const member = await resolveLineMemberContext(lineUserId);
  const existing = member.customer;
  if (existing) {
    if (member.state === 'member_missing_store') {
      await replyLineMessage(replyToken, buildRegisterGateMessages(undefined, {
        mode: 'complete_store',
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        returnIntent: opts?.resumeAfter === 'enter_code' ? 'enter_code' : 'refill',
      }));
      return;
    }
    if (opts?.resumeAfter === 'enter_code') {
      await replyLineMessage(replyToken, [
        {
          type: 'text',
          text: `這隻毛孩已經開過戶囉（${existing.name}），直接輸入序號就可以了。`,
        },
        ...buildEnterCodePromptMessages(),
      ]);
      return;
    }
    // 舊介紹卡「立即開戶」／重複開戶：改回「開始換罐」下一步卡，不重跑開戶文案
    await replyLineMessage(
      replyToken,
      buildJarStartMessages({
        registered: true,
        customerName: existing.name,
        registerLiffUrl: getLiffUrlIfConfigured('register'),
        refillLiffUrl: getLiffUrlIfConfigured('refill'),
      }),
    );
    return;
  }

  // 開戶接手：清掉開箱錯誤門市候選，避免暱稱被當成「選門市」
  await pauseJibaUnboxStoreConfirm(lineUserId).catch((err) => {
    console.error('[line] pause jiba on register start failed', err);
  });

  await upsertLineChatSession(lineUserId, 'register', 'name', {
    resumeAfter: opts?.resumeAfter ?? null,
  });
  await replyLineText(
    replyToken,
    opts?.resumeAfter === 'enter_code'
      ? `${LINE_REGISTER_INTRO}\n\n（開完會自動帶你回輸入序號）`
      : LINE_REGISTER_INTRO,
  );
}

export async function handleRegisterFlowMessage(
  replyToken: string,
  lineUserId: string,
  text: string,
): Promise<boolean> {
  const session = await getActiveRegisterSession(lineUserId);
  if (!session) return false;

  const draft = parseRegisterDraft(session.payload);
  const trimmed = text.trim();

  if (CANCEL_RE.test(trimmed)) {
    await clearLineChatSession(lineUserId);
    await replyMenuHub(replyToken, lineUserId, {
      registered: Boolean(await findCustomerByLineUserId(lineUserId)),
      body: '好喔，開戶先幫你暫停。想繼續再開時，再點「開戶」就好。',
    });
    return true;
  }

  // 四格選單／世界入口優先：清掉開戶暫存，交回一般訊息處理
  if (isRegisterNavLeaveText(trimmed)) {
    await clearLineChatSession(lineUserId);
    return false;
  }

  if (session.step === 'store') {
    if (registerStoreStepAction(trimmed) === 'cancel') {
      await clearLineChatSession(lineUserId);
      await replyMenuHub(replyToken, lineUserId, {
        registered: false,
        body: '好，開戶先暫停。',
      });
      return true;
    }

    // 按鈕之外也接受直接輸入店名，避免 LINE 顯示文字或使用者手打時陷入重複選店。
    const typedStore = await resolveTypedSignupStore(trimmed);
    if (typedStore) {
      await acceptSignupStore(replyToken, lineUserId, draft, typedStore);
      return true;
    }

    // 找不到才重送一次乾淨的店家卡，不再額外回「打字未開放」。
    await replyLineMessage(replyToken, await buildStorePickerMessages());
    return true;
  }

  if (session.step === 'name') {
    if (!trimmed || trimmed.length > 80) {
      await replyRegisterStepPromptOnce(
        replyToken,
        lineUserId,
        'name',
        draft,
        '暱稱請填 1–80 字。',
      );
      return true;
    }
    draft.name = trimmed;
    await upsertLineChatSession(lineUserId, 'register', 'phone', draft);
    await replyLineText(replyToken, LINE_REGISTER_PHONE_PROMPT);
    return true;
  }

  if (session.step === 'phone') {
    const phone = trimmed.replace(/\s/g, '');
    if (!/^09\d{8}$/.test(phone) && !/^\+?\d{8,15}$/.test(phone)) {
      await replyRegisterStepPromptOnce(
        replyToken,
        lineUserId,
        'phone',
        draft,
        '手機格式好像不對，再試一次（例：0912345678）。',
      );
      return true;
    }
    draft.phone = phone;
    await askForSignupStore(replyToken, lineUserId, draft);
    return true;
  }

  if (session.step === 'pet_name') {
    if (!trimmed || SKIP_RE.test(trimmed)) {
      await replyRegisterStepPromptOnce(
        replyToken,
        lineUserId,
        'pet_name',
        draft,
        '毛孩名字可以先填一下嗎？這樣罐庫才知道要記在誰名下喔。',
      );
      return true;
    }
    draft.petName = trimmed.slice(0, 80);
    await upsertLineChatSession(lineUserId, 'register', 'species', draft);
    await replyLineMessage(replyToken, buildSpeciesPickerMessages());
    return true;
  }

  if (session.step === 'pet_other') {
    draft.petSpeciesOther = trimmed.slice(0, 120);
    await upsertLineChatSession(lineUserId, 'register', 'confirm', draft);
    await replyLineMessage(replyToken, buildRegisterConfirmMessages(formatRegisterSummary(draft)));
    return true;
  }

  // 相容已停在舊「品種／生日」步驟的未完成開戶：下一則訊息直接進入確認。
  if (session.step === 'breed' || session.step === 'birthday') {
    draft.petBreed = null;
    draft.petBirthday = null;
    await upsertLineChatSession(lineUserId, 'register', 'confirm', draft);
    await replyLineMessage(replyToken, buildRegisterConfirmMessages(formatRegisterSummary(draft)));
    return true;
  }

  return false;
}

export async function handleRegisterPostback(
  replyToken: string,
  lineUserId: string,
  params: URLSearchParams,
): Promise<boolean> {
  const action = params.get('jd');
  if (
    action !== 'store' &&
    action !== 'sp' &&
    action !== 'reg_ok' &&
    action !== 'reg_no'
  ) {
    return false;
  }

  const session = await getActiveRegisterSession(lineUserId);
  if (!session) {
    if (action === 'store' || action === 'sp') {
      await replyLineText(replyToken, `請先點「${LINE_BTN.register}」重新開始。`);
      return true;
    }
    return false;
  }

  const draft = parseRegisterDraft(session.payload);

  if (action === 'store') {
    const code = params.get('c');
    const store = code && (await listSignupStores()).find(row => row.slug === code);
    if (!store) {
      await replyLineMessage(replyToken, await buildStorePickerMessages());
      return true;
    }
    await acceptSignupStore(replyToken, lineUserId, draft, store);
    return true;
  }

  if (action === 'reg_no') {
    await clearLineChatSession(lineUserId);
    await replyMenuHub(replyToken, lineUserId, {
      registered: false,
      body: `好，先不算。要開再點「${LINE_BTN.register}」。`,
    });
    return true;
  }

  if (action === 'sp') {
    const code = params.get('c');
    if (!code || !PET_SPECIES_CODES.includes(code as PetSpeciesCode)) {
      await replyLineText(replyToken, '請點選下方毛孩種類按鈕。');
      return true;
    }
    draft.petSpecies = code;
    draft.petSpeciesOther = null;
    if (code === 'other') {
      await upsertLineChatSession(lineUserId, 'register', 'pet_other', draft);
      await replyLineText(replyToken, '其他種類是？（例：刺蝟）');
      return true;
    }
    await upsertLineChatSession(lineUserId, 'register', 'confirm', draft);
    await replyLineMessage(replyToken, buildRegisterConfirmMessages(formatRegisterSummary(draft)));
    return true;
  }

  if (action === 'reg_ok') {
    if (session.step === 'store') {
      await replyLineMessage(replyToken, await buildStorePickerMessages());
      return true;
    }
    if (session.step !== 'confirm' || !draft.name || !draft.phone || !draft.petName || !draft.petSpecies) {
      await replyLineText(replyToken, `資料不完整，請重新點「${LINE_BTN.register}」。`);
      await clearLineChatSession(lineUserId);
      return true;
    }

    if (!draft.signupStore || !(await isSignupStoreId(draft.signupStore))) {
      await askForSignupStore(replyToken, lineUserId, draft);
      return true;
    }

    try {
      const created = await createLineCustomerRecord({
        name: draft.name,
        phone: draft.phone,
        lineUserId,
        signupStore: draft.signupStore,
        petSpecies: draft.petSpecies,
        petSpeciesOther: draft.petSpeciesOther ?? null,
        petName: draft.petName,
        petBreed: null,
        petAgeYears: null,
        petBirthday: null,
      });
      await ensureJarExchangeService(prisma, created.id);
      runAfterReply(showClubMenu(lineUserId, true, true));
      const resumeAfter = draft.resumeAfter;
      await clearLineChatSession(lineUserId);

      const petLabel = resolvePetSpeciesLabel(
        draft.petSpecies ?? null,
        draft.petSpeciesOther ?? null,
      );
      const storeLabel = created.storeName;
      const storeLine = storeLabel ? `\n合作店：${storeLabel}` : '';
      const doneText = `開戶完成囉，謝謝你～${draft.name}${storeLine}\n毛孩：${petLabel ?? ''} · ${draft.petName}`;
      const storeId = draft.signupStore ?? '';
      const nextHint =
        storeId && storeLabel
          ? buildPostBindPointsHint({
              storeId,
              storeName: storeLabel,
              pointsToRedeem: GROOMING_COUPON_POINTS,
            })
          : JAR_ENTER_HINT_REGISTERED;

      if (resumeAfter === 'enter_code') {
        await replyLineMessage(replyToken, [
          { type: 'text', text: `${doneText}\n\n接下來可以這樣做～` },
          { type: 'text', text: nextHint },
        ]);
      } else {
        await replyLineMessage(replyToken, [
          {
            type: 'text',
            text: `${doneText}\n\n${nextHint}`,
          },
          ...buildWorldHubMessages('jar', { registered: true }),
        ]);
      }
    } catch (e) {
      if (e instanceof SignupStoreUnavailableError) {
        await askForSignupStore(replyToken, lineUserId, draft);
        return true;
      }
      await replyLineText(
        replyToken,
        e instanceof Error ? e.message : '開戶好像沒成功，晚點再試一次，或直接跟我們說喔。',
      );
    }
    return true;
  }

  return false;
}

export function formatRegisterSummary(draft: ChatRegisterDraft): string {
  const lines: string[] = [];
  lines.push(`稱呼：${draft.name ?? '—'}`);
  lines.push(`手機：${draft.phone ?? '—'}`);
  const storeLabel = draft.signupStoreName ?? resolveSignupStoreLabel(draft.signupStore ?? null);
  if (storeLabel) {
    const storeId = draft.signupStore ?? '';
    lines.push(`合作店：${storeLabel}`);
    if (storeId) {
      lines.push(`可折美容：${formatGroomingCouponDiscountForStore(storeId, storeLabel)}`);
    }
  }
  if (draft.petName) {
    lines.push(
      `毛孩：${resolvePetSpeciesLabel(draft.petSpecies ?? null, draft.petSpeciesOther ?? null) ?? '—'} · ${draft.petName}`,
    );
  }
  return lines.join('\n');
}
