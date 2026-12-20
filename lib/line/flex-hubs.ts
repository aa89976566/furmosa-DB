import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FURMOSA_BRAND_LINKS } from '@/lib/line/brand-links';
import {
  CHAOS_DIALOGUE,
  JAR_ENTER_BLOCKED_GUEST,
  JAR_ENTER_HINT_REGISTERED,
  JAR_FLOW_STORY,
  buildJarHubItems,
  type WorldMenuItem,
} from '@/lib/line/brand-worlds';
import {
  BRAND_SURFACE,
  WORLD_THEME,
  type WorldTheme,
} from '@/lib/line/card-theme';
import { buildJarDialogueBubble } from '@/lib/line/jar-dialogue-shell';
import {
  getLiffUrlIfConfigured,
  getMemberCenterLiffUrlIfConfigured,
} from '@/lib/line/liff-config';
import { LINE_BTN } from '@/lib/line/line-copy';
import type { RegisterResumeAfter } from '@/lib/line/chat-session';
import { REFILL_STORE_COUPON_DISCOUNT } from '@/lib/coupons/store-discount';
import type { JarDepositSnapshot } from '@/lib/line/jar-deposit-copy';
import { memberRewardProgress } from '@/lib/line/member-dashboard';
import type { LineReplyMessage } from '@/lib/line/reply';

/**
 * Flex／LINE 圖片用的公開網址。
 * 避免用短期 Preview deployment host（LINE 抓圖會失敗 → 整段 reply 被拒 → 使用者無反應）。
 */
export function lineAssetUrl(path: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim() || '';
  const looksEphemeral =
    /vercel\.app$/i.test(configured) &&
    !/^https:\/\/furmosa-db\.vercel\.app\/?$/i.test(configured);
  const base =
    configured && !looksEphemeral
      ? configured
      : 'https://hq.furmosa.com';
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${base.replace(/\/$/, '')}${clean}`;
}

export function cardHeroUrl(heroKey: string): string {
  return lineAssetUrl(`/line/cards/${heroKey}.png`);
}

/** 活動中心：優先輪播 cover，其次活動海報 */
export function eventsCoverUrl(): string {
  const card = join(process.cwd(), 'public/line/cards/chaos-events.png');
  if (existsSync(card)) return cardHeroUrl('chaos-events');
  const poster = join(process.cwd(), 'public/line/events/poster.jpg');
  if (existsSync(poster)) return lineAssetUrl('/line/events/poster.jpg');
  return cardHeroUrl('chaos-events');
}

/** @deprecated 改用 eventsCoverUrl */
export function eventsPosterUrl(): string | null {
  const abs = join(process.cwd(), 'public/line/events/poster.jpg');
  if (!existsSync(abs)) return null;
  return lineAssetUrl('/line/events/poster.jpg');
}

/** 點按鈕後：舊輪播 cover → 圖片，再接對話氣泡（LINE 單次回覆最多 5 則） */
export function buildCoverDialogueMessages(opts: {
  coverUrl: string;
  lines: string[];
  trailing?: LineReplyMessage[];
}): LineReplyMessage[] {
  const texts = opts.lines
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((text): LineReplyMessage => ({ type: 'text', text }));
  const trailing = opts.trailing ?? [];
  // image + ≤3 text + trailing，總數壓在 5
  const room = Math.max(0, 4 - texts.length);
  return [
    {
      type: 'image',
      originalContentUrl: opts.coverUrl,
      previewImageUrl: opts.coverUrl,
    },
    ...texts,
    ...trailing.slice(0, room),
  ];
}

/** 嗷嗚計劃 → 青蛙誰在怕：輪播 cover＋對話（有網址再附進入按鈕） */
export function buildFrogProjectMessages(opts?: {
  registered?: boolean;
  includeHub?: boolean;
}): LineReplyMessage[] {
  const frogUrl = FURMOSA_BRAND_LINKS.frogProject();
  const trailing: LineReplyMessage[] = [];
  if (frogUrl) {
    trailing.push(
      buildButtonMenuFlex({
        altText: '青蛙誰在怕',
        theme: WORLD_THEME.chaos,
        title: '青蛙誰在怕',
        subtitle: '專案在外面，點進去看。',
        items: [
          {
            label: '進入青蛙誰在怕',
            action: { type: 'uri', uri: frogUrl },
            style: 'primary',
          },
        ],
      }),
    );
  }
  return buildCoverDialogueMessages({
    coverUrl: cardHeroUrl('chaos-frog'),
    lines: CHAOS_DIALOGUE.chaos_frog,
    trailing,
  });
}

/** 活動中心：輪播 cover＋邀請丟想法（bark） */
export function buildEventsCenterMessages(opts?: {
  registered?: boolean;
  includeHub?: boolean;
}): LineReplyMessage[] {
  return buildCoverDialogueMessages({
    coverUrl: eventsCoverUrl(),
    lines: CHAOS_DIALOGUE.chaos_events,
  });
}

/** 換罐流程：無圖故事卡（八幕循環） */
export function buildJarFlowStoryMessages(): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;
  const stepBoxes = JAR_FLOW_STORY.steps.map((step, idx) => ({
    type: 'box',
    layout: 'vertical',
    spacing: 'xs',
    margin: idx === 0 ? 'lg' : 'md',
    contents: [
      {
        type: 'text',
        text: step.act,
        weight: 'bold',
        size: 'sm',
        color: theme.accent,
        wrap: true,
      },
      {
        type: 'text',
        text: step.beat,
        size: 'sm',
        color: theme.ink,
        wrap: true,
      },
    ],
  }));

  return [
    {
      type: 'flex',
      altText: `${JAR_FLOW_STORY.title}：${JAR_FLOW_STORY.subtitle}`,
      contents: buildJarDialogueBubble({
        bodyContents: [
          {
            type: 'text',
            text: JAR_FLOW_STORY.title,
            weight: 'bold',
            size: 'lg',
            color: theme.ink,
            wrap: true,
          },
          {
            type: 'text',
            text: JAR_FLOW_STORY.subtitle,
            size: 'sm',
            color: theme.muted,
            wrap: true,
            margin: 'sm',
          },
          {
            type: 'separator',
            margin: 'md',
            color: theme.rule,
          },
          ...stepBoxes,
        ],
      }),
    },
  ];
}

/** 換罐說明子項：介紹＝主視覺＋完整 Flex；流程＝故事卡；FAQ＝規則 Q&A */
export async function buildJarExplainTopicMessages(
  topic: 'intro' | 'flow' | 'faq',
  opts?: { registered?: boolean },
): Promise<LineReplyMessage[]> {
  if (topic === 'flow') {
    return buildJarFlowStoryMessages();
  }
  // 動態 import 避免 flex-hubs ↔ refill-intro 循環；熱路徑由 handle-event 直接 import
  if (topic === 'faq') {
    const { buildJarFaqFlexMessages } = await import('@/lib/line/refill-intro-flex');
    return buildJarFaqFlexMessages();
  }
  const { buildJarIntroMessages } = await import('@/lib/line/refill-intro-flex');
  return buildJarIntroMessages({ registered: opts?.registered });
}

type CardAction =
  | { type: 'postback'; data: string; displayText?: string }
  | { type: 'uri'; uri: string }
  | { type: 'message'; text: string };

type MenuButtonItem = {
  label: string;
  height?: 'sm' | 'md';
  mark?: string;
  action: CardAction;
  style?: 'primary' | 'secondary' | 'link';
};

function toLineAction(action: CardAction, label: string) {
  const safeLabel = label.slice(0, 20);
  if (action.type === 'postback') {
    return {
      type: 'postback' as const,
      label: safeLabel,
      data: action.data,
      displayText: action.displayText ?? label,
    };
  }
  if (action.type === 'uri') {
    return { type: 'uri' as const, label: safeLabel, uri: action.uri };
  }
  return { type: 'message' as const, label: safeLabel, text: action.text };
}

/**
 * 垂直按鈕選單（取代 carousel）
 * 選項由上往下排在同一則對話氣泡內，不用左右滑。
 */
export function buildButtonMenuFlex(opts: {
  altText: string;
  theme: WorldTheme;
  title?: string;
  subtitle?: string;
  items: MenuButtonItem[];
  /** 換罐計劃：整卡鋪狗鼻底圖背景 */
  dogFrame?: boolean;
}): LineReplyMessage {
  const buttons = opts.items.slice(0, 13).map((item) => {
    // 按鈕只留文字，不加 emoji icon
    const label = item.label.trim();
    return {
      type: 'button',
      style: item.style ?? 'secondary',
      height: item.height ?? 'sm',
      color: item.style === 'primary' ? opts.theme.accent : undefined,
      action: toLineAction(item.action, label),
    };
  });

  const bodyContents: Record<string, unknown>[] = [];
  if (opts.title) {
    bodyContents.push({
      type: 'text',
      text: opts.title,
      weight: 'bold',
      size: 'lg',
      color: opts.theme.ink,
      wrap: true,
    });
  }
  if (opts.subtitle) {
    bodyContents.push({
      type: 'text',
      text: opts.subtitle,
      size: 'sm',
      color: opts.theme.muted,
      wrap: true,
      margin: opts.title ? 'sm' : undefined,
    });
  }

  if (opts.dogFrame) {
    return {
      type: 'flex',
      altText: opts.altText,
      contents: buildJarDialogueBubble({
        bodyContents,
        footerContents: buttons,
      }),
    };
  }

  return {
    type: 'flex',
    altText: opts.altText,
    contents: {
      type: 'bubble',
      size: 'mega',
      styles: {
        body: { backgroundColor: opts.theme.card },
        footer: { backgroundColor: opts.theme.soft },
      },
      ...(bodyContents.length
        ? {
            body: {
              type: 'box',
              layout: 'vertical',
              spacing: 'sm',
              paddingAll: '18px',
              backgroundColor: opts.theme.card,
              contents: bodyContents,
            },
          }
        : {}),
      footer: {
        type: 'box',
        layout: 'vertical',
        spacing: 'sm',
        paddingAll: '12px',
        backgroundColor: opts.theme.soft,
        contents: buttons,
      },
    },
  };
}

/**
 * @deprecated 輪播大卡已改按鈕選單；保留給少數測試／相容路徑
 */
export function buildActionCard(opts: {
  theme: WorldTheme;
  mark: string;
  title: string;
  subtitle: string;
  heroKey: string;
  action: CardAction;
  ctaLabel?: string;
  emphasized?: boolean;
}): Record<string, unknown> {
  const { theme } = opts;
  const action =
    opts.action.type === 'postback'
      ? {
          type: 'postback' as const,
          data: opts.action.data,
          displayText: opts.action.displayText ?? opts.title,
        }
      : opts.action.type === 'uri'
        ? { type: 'uri' as const, uri: opts.action.uri }
        : { type: 'message' as const, text: opts.action.text };

  return {
    type: 'bubble',
    size: 'mega',
    action,
    styles: {
      body: { backgroundColor: theme.card },
    },
    hero: {
      type: 'image',
      url: cardHeroUrl(opts.heroKey),
      size: 'full',
      aspectRatio: '3:2',
      aspectMode: 'cover',
    },
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'lg',
      paddingAll: '22px',
      paddingTop: '18px',
      backgroundColor: theme.card,
      contents: [
        {
          type: 'text',
          text: opts.title,
          weight: 'bold',
          size: 'xl',
          color: theme.ink,
          wrap: true,
        },
        {
          type: 'text',
          text: opts.subtitle,
          size: 'sm',
          color: theme.muted,
          wrap: true,
          margin: 'sm',
        },
      ],
    },
  };
}

function itemToButton(
  item: WorldMenuItem,
  opts?: { primaryId?: string },
): MenuButtonItem {
  const action: CardAction = item.uri
    ? { type: 'uri', uri: item.uri }
    : item.message
      ? { type: 'message', text: item.message }
      : { type: 'postback', data: `jd=${item.id}`, displayText: item.label };
  const isPrimary = opts?.primaryId === item.id;
  return {
    label: item.label,
    action,
    style: isPrimary ? 'primary' : 'secondary',
  };
}

function menuFromItems(opts: {
  altText: string;
  theme: WorldTheme;
  title?: string;
  subtitle?: string;
  items: WorldMenuItem[];
  primaryId?: string;
  dogFrame?: boolean;
}): LineReplyMessage {
  return buildButtonMenuFlex({
    altText: opts.altText,
    theme: opts.theme,
    title: opts.title,
    subtitle: opts.subtitle,
    items: opts.items.map((item) => itemToButton(item, { primaryId: opts.primaryId })),
    dogFrame: opts.dogFrame,
  });
}

/**
 * 換罐主導覽：對齊已確認的官網黃藍視覺。
 * 不再沿用綠色狗鼻背景；功能入口維持完整，避免改版時遺失既有能力。
 */
function buildJarNavigationMenu(opts: {
  items: WorldMenuItem[];
  primaryId?: string;
}): LineReplyMessage {
  const blue = '#2F6FBB';
  const blueSoft = '#EAF3FF';
  const yellow = '#FFD348';
  const cream = '#FFFAF0';
  const ink = '#17335B';
  const muted = '#5C7090';
  const border = '#8BB6ED';

  const rows = opts.items.map((item) => {
    const action: CardAction = item.uri
      ? { type: 'uri', uri: item.uri }
      : item.message
        ? { type: 'message', text: item.message }
        : { type: 'postback', data: `jd=${item.id}`, displayText: item.label };
    const isPrimary = item.id === opts.primaryId;
    const componentAction =
      action.type === 'postback'
        ? {
            type: 'postback' as const,
            data: action.data,
            displayText: action.displayText ?? item.label,
          }
        : action.type === 'uri'
          ? { type: 'uri' as const, uri: action.uri }
          : { type: 'message' as const, text: action.text };

    return {
      type: 'box',
      layout: 'horizontal',
      paddingAll: '13px',
      margin: 'sm',
      cornerRadius: '12px',
      borderWidth: 'light',
      borderColor: isPrimary ? blue : border,
      backgroundColor: isPrimary ? blue : '#FFFFFF',
      action: componentAction,
      contents: [
        {
          type: 'text',
          text: item.label,
          size: 'sm',
          weight: 'bold',
          color: isPrimary ? '#FFFFFF' : ink,
          flex: 1,
          wrap: true,
        },
        {
          type: 'text',
          text: item.uri ? '↗' : '›',
          size: 'md',
          weight: 'bold',
          color: isPrimary ? '#FFFFFF' : blue,
          align: 'end',
          flex: 0,
        },
      ],
    };
  });

  return {
    type: 'flex',
    altText: '換罐計畫｜從這裡開始',
    contents: {
      type: 'bubble',
      size: 'mega',
      styles: {
        body: { backgroundColor: cream },
      },
      body: {
        type: 'box',
        layout: 'vertical',
        paddingAll: '0px',
        backgroundColor: cream,
        contents: [
          {
            type: 'box',
            layout: 'vertical',
            height: '10px',
            backgroundColor: yellow,
            contents: [{ type: 'filler' }],
          },
          {
            type: 'box',
            layout: 'vertical',
            paddingAll: '18px',
            spacing: 'sm',
            contents: [
              {
                type: 'text',
                text: '換罐計畫',
                size: 'xs',
                weight: 'bold',
                color: blue,
              },
              {
                type: 'text',
                text: '從這裡開始',
                size: 'xl',
                weight: 'bold',
                color: ink,
                wrap: true,
              },
              {
                type: 'text',
                text: '開戶、存序號、查紀錄，都在同一條路上。',
                size: 'sm',
                color: muted,
                wrap: true,
                margin: 'xs',
              },
              {
                type: 'box',
                layout: 'vertical',
                margin: 'md',
                paddingAll: '10px',
                cornerRadius: '12px',
                backgroundColor: blueSoft,
                contents: [
                  {
                    type: 'text',
                    text: '空罐先別丟。你今天想處理哪一件事？',
                    size: 'sm',
                    color: ink,
                    wrap: true,
                  },
                ],
              },
              ...rows,
            ],
          },
        ],
      },
    },
  };
}

/** 聊天內備援：與正式 Rich Menu 同一組六個入口。 */
export function buildThreeWorldsMenuMessages(opts?: { body?: string }): LineReplyMessage[] {
  const intro = opts?.body ?? '想做什麼，從這裡開始。';
  const refillUrl = getLiffUrlIfConfigured('refill');
  return [
    buildButtonMenuFlex({
      altText: '匠寵入口',
      theme: WORLD_THEME.jar,
      title: '匠寵',
      subtitle: intro,
      items: [
        { label: '買零食', action: { type: 'message', text: '線上購物' }, style: 'primary' },
        { label: '換罐／買第一罐', action: refillUrl
          ? { type: 'uri', uri: refillUrl }
          : { type: 'message', text: '換罐計畫' }, style: 'primary' },
        { label: '會員中心', action: { type: 'message', text: '會員中心' }, style: 'primary' },
        { label: '輸入序號', action: { type: 'message', text: '輸入序號' }, style: 'primary' },
        { label: '點數折價券', action: { type: 'message', text: '點數折價券' }, style: 'primary' },
        { label: '申請合作', action: { type: 'message', text: '申請合作' }, style: 'primary' },
      ],
    }),
  ];
}

export function buildWorldHubMessages(
  hub: 'jar',
  opts?: { registered?: boolean; body?: string },
): LineReplyMessage[] {
  const registered = opts?.registered ?? false;
  const theme = WORLD_THEME[hub];

  const hubCfg = buildJarHubItems(registered, {
    registerLiffUrl: getLiffUrlIfConfigured('register'),
    refillLiffUrl: getLiffUrlIfConfigured('refill'),
    profileLiffUrl: getMemberCenterLiffUrlIfConfigured(),
  });
  const messages: LineReplyMessage[] = [];
  if (opts?.body) messages.push({ type: 'text', text: opts.body });
  messages.push(buildJarNavigationMenu({
    items: hubCfg.items,
    primaryId: hubCfg.primaryId || undefined,
  }));
  return messages;
}

/** 未開戶擋序號：垂直按鈕 */
export function buildRegisterGateMessages(
  text?: string,
  opts?: {
    registerLiffUrl?: string | null;
    returnIntent?: RegisterResumeAfter;
    reason?: RegisterResumeAfter;
    mode?: 'register' | 'complete_store';
  },
): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;
  const mode = opts?.mode ?? 'register';
  const reason = opts?.reason ?? opts?.returnIntent ?? 'enter_code';
  const title = mode === 'complete_store' ? '補上合作店家' : '先幫毛孩開戶';
  const subtitle = text ?? (
    mode === 'complete_store'
      ? '選好平常換罐的店家，就能繼續' + ({
          enter_code: '輸入序號', profile: '查看會員資料', refill: '換罐預購', savings: '查看點數與折價券',
        } as const)[reason] + '。不用重新註冊。'
      : reason === 'profile'
        ? '完成會員註冊後，就能查看會員資料、毛孩資料、綁定店家、預購與換罐紀錄。'
        : reason === 'savings'
          ? '完成會員註冊後，就能查看換罐點數與店家折價券。'
          : reason === 'refill' ? '完成會員註冊並選擇合作店家，就能繼續換罐預購。' : JAR_ENTER_BLOCKED_GUEST
  );
  const registerLiffUrl =
    opts && 'registerLiffUrl' in opts
      ? opts.registerLiffUrl?.trim() || null
      : getLiffUrlIfConfigured('register');
  const returnUrl = registerLiffUrl && opts?.returnIntent
    ? appendRegisterReturnIntent(registerLiffUrl, opts.returnIntent)
    : registerLiffUrl;
  const fallback: MenuButtonItem = {
    label: mode === 'complete_store' ? '在聊天室補上店家' : '在聊天室註冊',
    action: {
      type: 'postback', data: returnUrl && !opts?.returnIntent ? 'jd=jar_reg'
        : 'jd=jar_reg&next=' + (opts?.returnIntent ?? reason),
    },
    style: returnUrl ? 'link' : 'primary',
  };
  return [
    buildButtonMenuFlex({
      altText: title,
      theme,
      title,
      subtitle: subtitle.replace(/\n/g, ' '),
      dogFrame: true,
      items: returnUrl ? [{
        label: mode === 'complete_store' ? '補上合作店家' : LINE_BTN.registerNow,
        action: { type: 'uri', uri: returnUrl }, style: 'primary',
      }, fallback] : [fallback],
    }),
  ];
}

function appendRegisterReturnIntent(
  registerLiffUrl: string,
  intent: RegisterResumeAfter,
): string {
  const url = new URL(registerLiffUrl);
  if (intent === 'enter_code' || intent === 'savings') {
    url.searchParams.set('next', intent);
  } else {
    url.searchParams.set(
      'return',
      intent === 'profile' ? '/liff/refill?view=profile' : '/liff/refill',
    );
  }
  return url.toString();
}

/** 什麼是換罐：相容舊入口；店家已在主選單，這裡不再重複 */
export function buildJarExplainMessages(): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;
  const sections: WorldMenuItem[] = [
    {
      id: 'jar_explain_intro',
      mark: '',
      label: '什麼是換罐計劃？',
      subtitle: '空罐怎麼變成下一罐，先看這頁。',
      heroKey: 'jar-explain',
      message: '什麼是換罐計劃？',
    },
    {
      id: 'jar_explain_flow',
      mark: '',
      label: '流程',
      subtitle: '從開戶到集點，八小步。',
      heroKey: 'jar-enter',
      message: '流程',
    },
    {
      id: 'jar_faq',
      mark: '',
      label: '毛爸媽常問',
      subtitle: '卡關時翻這頁就好。',
      heroKey: 'jar-faq',
      message: '毛爸媽常問',
    },
  ];
  // 打字「換罐計劃是什麼」仍可進說明；不再重複店家與「點下面按鈕」
  return [
    menuFromItems({
      altText: '換罐說明',
      theme,
      title: '換罐說明',
      subtitle: '想先看哪一段？',
      items: sections,
      dogFrame: true,
    }),
  ];
}

export function buildEnterCodePromptMessages(): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;
  return [
    { type: 'text', text: JAR_ENTER_HINT_REGISTERED },
    buildButtonMenuFlex({
      altText: '輸入序號',
      theme,
      title: '輸入序號',
      subtitle: '罐底 8 碼，直接打在對話框就好。',
      dogFrame: true,
      items: [
        {
          label: '我的會員',
          action: { type: 'message', text: '我的會員' },
          style: 'secondary',
        },
      ],
    }),
  ];
}

/**
 * 「開始換罐」點擊後的分流卡（依當下開戶狀態，不當場寫死進介紹 Flex）。
 * - 已開戶：下一步選單（輸入序號／線上預購／會員）
 * - 未開戶：先開戶，完成後可接回序號
 */
export function buildJarStartMessages(opts: {
  registered: boolean;
  customerName?: string | null;
  registerLiffUrl?: string | null;
  refillLiffUrl?: string | null;
}): LineReplyMessage[] {
  const theme = WORLD_THEME.jar;

  if (!opts.registered) {
    const rawRegisterLiffUrl =
      'registerLiffUrl' in opts
        ? opts.registerLiffUrl?.trim() || null
        : getLiffUrlIfConfigured('register');
    const registerLiffUrl = rawRegisterLiffUrl
      ? appendRegisterReturnIntent(rawRegisterLiffUrl, 'refill')
      : null;
    return [
      buildButtonMenuFlex({
        altText: '開始換罐・先開戶',
        theme,
        title: '開始換罐',
        subtitle: '到店換罐可先查合作店。開戶後就能登錄序號、查點數。',
        dogFrame: true,
        items: [
          {
            label: '幫毛孩開戶',
            action: registerLiffUrl
              ? { type: 'uri', uri: registerLiffUrl }
              : {
                  type: 'postback',
                  data: 'jd=jar_reg&next=refill',
                  displayText: '幫毛孩開戶',
                },
            style: 'primary',
          },
          {
            label: '什麼是換罐計劃？',
            action: { type: 'message', text: '什麼是換罐計劃？' },
            style: 'secondary',
          },
          {
            label: '查看合作店',
            action: { type: 'message', text: '查看合作店' },
            style: 'link',
          },
        ],
      }),
    ];
  }

  const items: MenuButtonItem[] = [];
  const refillUrl = opts.refillLiffUrl?.trim();
  if (refillUrl) {
    items.push({
      label: '線上預購換罐',
      action: { type: 'uri', uri: refillUrl },
      style: 'primary',
    });
  }
  items.push(
    {
      label: '到店換罐｜查看合作店',
      action: { type: 'message', text: '查看合作店' },
      style: 'primary',
    },
    {
      label: '輸入序號',
      action: { type: 'message', text: '輸入序號' },
      style: 'primary',
    },
    {
      label: '我的會員',
      action: { type: 'message', text: '我的會員' },
      style: 'primary',
    },
    {
      label: '看本期口味',
      action: { type: 'message', text: '看本期口味' },
      style: 'primary',
    },
  );

  return [
    buildButtonMenuFlex({
      altText: '開始換罐',
      theme,
      title: '開始換罐',
      subtitle: '先線上預購，再到綁定合作店領取；續罐記得帶完整空罐。',
      dogFrame: true,
      items,
    }),
  ];
}

/**
 * 會員中心只回這張卡，不再接舊版「野放／美容／回家」導覽。
 * 主要下一步與換罐入口共用同一套藍色按鈕。
 */
export function buildMemberHubMessages(
  snapshot: JarDepositSnapshot,
  opts?: { refillLiffUrl?: string | null },
): LineReplyMessage[] {
  const { label: progressLine } = memberRewardProgress(snapshot.pointsBalance);
  const refillUrl = opts?.refillLiffUrl?.trim();
  const identity = snapshot.petName
    ? `${snapshot.customerName}・${snapshot.petName}`
    : snapshot.customerName;
  const store = snapshot.storeName?.trim() || '尚未顯示綁定合作店';
  const coupon = typeof snapshot.availableCouponCount === 'number'
    ? `可用折價券：${snapshot.availableCouponCount} 張`
    : null;
  const subtitle = [
    identity,
    `綁定店家：${store}`,
    `目前點數：${snapshot.pointsBalance}`,
    `累積換罐：${snapshot.jarsDeposited} 罐`,
    coupon,
    progressLine,
  ].filter(Boolean).join('\n');

  return [
    buildButtonMenuFlex({
      altText: '我的會員',
      theme: WORLD_THEME.jar,
      title: '我的會員',
      subtitle,
      dogFrame: true,
      items: [
        {
          label: '線上預購換罐',
          action: refillUrl
            ? { type: 'uri', uri: refillUrl }
            : { type: 'message', text: '線上預購換罐' },
          style: 'primary',
        },
        {
          label: '輸入序號',
          action: { type: 'message', text: '輸入序號' },
          style: 'primary',
        },
        {
          label: '換罐紀錄',
          action: { type: 'postback', data: 'jd=jar_history', displayText: '換罐紀錄' },
          style: 'primary',
        },
      ],
    }),
  ];
}

function couponProgressText(progress: ReturnType<typeof memberRewardProgress>) {
  const offer = `NT$${REFILL_STORE_COUPON_DISCOUNT} 店家折價券`;
  return progress.canRedeem
    ? `已滿 ${progress.target} 點，可兌換 ${offer}。`
    : `再集 ${progress.remaining} 點即可兌換 ${offer}。`;
}

export function buildJarAlreadyCreditedFlex(balance: number): LineReplyMessage {
  const progress = memberRewardProgress(balance);
  const title = '這罐已經集過點囉！';
  const label = '查看我的點數';
  return buildButtonMenuFlex({
    altText: title,
    theme: WORLD_THEME.jar,
    title,
    subtitle: `這組序號已成功累積 1 點。\n目前共有 ${progress.current} 點，${couponProgressText(progress)}`,
    items: [{ label, style: 'primary', height: 'md', action: { type: 'postback', data: 'jd=cp_points', displayText: label } }],
  });
}

/**
 * 點數與折價券使用獨立卡片，不再重複整張會員中心。
 * 兌換仍沿用既有二次確認流程，避免誤觸直接扣點。
 */
export function buildPointsCouponsMessages(
  snapshot: JarDepositSnapshot,
): LineReplyMessage[] {
  const progress = memberRewardProgress(snapshot.pointsBalance);
  const store = snapshot.storeName?.trim() || '尚未綁定合作店家';
  const items: MenuButtonItem[] = [];

  if (progress.canRedeem && snapshot.storeId) {
    const label = `兌換 NT$${REFILL_STORE_COUPON_DISCOUNT} 折價券`;
    items.push({
      label,
      action: { type: 'postback', data: 'jd=cp_groom', displayText: label },
      style: 'primary',
    });
  }
  items.push(
    {
      label: '我的折價券',
      action: { type: 'postback', data: 'jd=cp_list', displayText: '我的折價券' },
      style: 'primary',
    },
    {
      label: '換罐紀錄',
      action: { type: 'postback', data: 'jd=jar_history', displayText: '換罐紀錄' },
      style: 'primary',
    },
  );

  return [
    buildButtonMenuFlex({
      altText: '點數折價券',
      theme: WORLD_THEME.jar,
      title: '點數折價券',
      subtitle: [
        `目前點數：${snapshot.pointsBalance}`,
        `累積換罐：${snapshot.jarsDeposited} 罐`,
        ...(snapshot.availableCouponCount == null ? [] : [`可用折價券：${snapshot.availableCouponCount} 張`]),
        `綁定店家：${store}`,
        snapshot.storeId ? couponProgressText(progress) : snapshot.storeName?.trim()
          ? '請聯絡匠寵核對原店資料，再兌換折價券。'
          : '請先補上合作店家，再兌換折價券。',
      ].join('\n'),
      items,
    }),
  ];
}

/** 合作申請只顯示合作說明，不再附加整份主選單或會員入口。 */
export function buildPartnerApplyMessages(): LineReplyMessage[] {
  return [
    buildButtonMenuFlex({
      altText: '申請合作',
      theme: WORLD_THEME.jar,
      title: '申請合作',
      subtitle: [
        '直接在對話框留下資料，匠寵會由真人接續確認。',
        '',
        '1. 店家名稱與所在區域',
        '2. 聯絡人與電話',
        '3. 想合作的方式（進貨／寄賣／換罐計畫）',
        '',
        '送出資料不會自動建立店家，也不會更動既有會員綁定。',
      ].join('\n'),
      dogFrame: true,
      items: [
        {
          label: '聯繫匠寵',
          action: { type: 'postback', data: 'jd=partner_support', displayText: '聯繫匠寵' },
          style: 'primary',
        },
      ],
    }),
  ];
}

/** 存罐成功慶祝卡 */
export function buildJarSuccessFlex(opts: {
  code: string;
  pointsEarned: number;
  pointsBalance: number;
  jarsDeposited: number;
  progressLine: string;
}): LineReplyMessage {
  const theme = WORLD_THEME.jar;
  return {
    type: 'flex',
    altText: `存罐成功 +${opts.pointsEarned}`,
    contents: buildJarDialogueBubble({
      paddingAll: '20px',
      spacing: 'md',
      bodyContents: [
        {
          type: 'text',
          text: '罐進去了 ✨',
          weight: 'bold',
          size: 'xl',
          color: theme.accent,
        },
        {
          type: 'text',
          text: `序號 ${opts.code}  →  +${opts.pointsEarned}`,
          size: 'sm',
          color: theme.ink,
          wrap: true,
        },
        {
          type: 'separator',
          margin: 'md',
          color: theme.rule,
        },
        {
          type: 'text',
          text: `罐庫 ${opts.pointsBalance} 點　累積 ${opts.jarsDeposited} 罐`,
          size: 'sm',
          color: theme.ink,
          wrap: true,
          margin: 'md',
        },
        {
          type: 'text',
          text: opts.progressLine,
          size: 'xs',
          color: theme.muted,
          wrap: true,
        },
      ],
      footerContents: [
        {
          type: 'button',
          style: 'primary',
          height: 'sm',
          color: theme.accent,
          action: {
            type: 'postback',
            label: '🪪 我的會員',
            data: 'jd=jar_vault',
            displayText: '我的會員',
          },
        },
      ],
    }),
  };
}

/** @deprecated 舊灰底泡泡；保留給少數相容路徑 */
export function hubBubble(opts: {
  title: string;
  body: string;
  buttons: unknown[];
  altText: string;
}): LineReplyMessage {
  return {
    type: 'flex',
    altText: opts.altText,
    contents: {
      type: 'bubble',
      body: {
        type: 'box',
        layout: 'vertical',
        contents: [
          { type: 'text', text: opts.title, weight: 'bold', wrap: true },
          { type: 'text', text: opts.body, size: 'sm', wrap: true, color: BRAND_SURFACE.muted },
        ],
      },
    },
  };
}
