/** LIFF App ID（LINE Developers → LIFF） */

export type LiffPage = 'register' | 'profile' | 'rewards' | 'refill';

function readEnv(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v || undefined;
}

/** LINE Login Channel ID，用於驗證 LIFF ID Token。 */
export function getLineChannelId(): string {
  // Production already uses LINE_LOGIN_CHANNEL_ID for LINE Login. Keep the
  // legacy name as a fallback so older environments continue to work.
  const id = readEnv('LINE_LOGIN_CHANNEL_ID') ?? readEnv('LINE_CHANNEL_ID');
  if (!id) {
    throw new Error('缺少環境變數 LINE_LOGIN_CHANNEL_ID（或舊名稱 LINE_CHANNEL_ID）');
  }
  return id;
}

function getLiffIdOptional(page: LiffPage): string | undefined {
  const specific = {
    register: readEnv('LINE_LIFF_ID_REGISTER'),
    profile: readEnv('LINE_LIFF_ID_PROFILE'),
    rewards: readEnv('LINE_LIFF_ID_REWARDS'),
    refill: readEnv('LINE_LIFF_ID_REFILL'),
  }[page];
  const fallback = readEnv('LINE_LIFF_ID');
  return specific ?? fallback;
}

export function getLiffId(page: LiffPage): string {
  const id = getLiffIdOptional(page);
  if (!id) {
    throw new Error(`缺少 LIFF ID（${page}），請設定 LINE_LIFF_ID 或 LINE_LIFF_ID_${page.toUpperCase()}`);
  }
  return id;
}

/** 公開預約等可選場景：未設定時回傳 null，不強制 LIFF */
export function getLiffIdIfConfigured(page: LiffPage): string | null {
  return getLiffIdOptional(page) ?? null;
}

// Only an explicitly provisioned LIFF may open the shared pet book in Preview.
// undefined = regular routing, null = incomplete test setup. Never fall back to a live ID.
export function memberPetsPreviewLiffId(): string | null | undefined {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.MEMBER_PETS_ENABLED !== 'true') return undefined;
  const id = readEnv('MEMBER_PETS_PREVIEW_LIFF_ID');
  const channel = readEnv('LINE_LOGIN_CHANNEL_ID');
  if (!id || !channel || !/^\d+$/.test(channel) || !id.startsWith(channel + '-') ||
      !/^\d+-[a-zA-Z0-9_-]+$/.test(id)) return null;
  return id;
}

export function getLiffUrl(page: LiffPage): string {
  return `https://liff.line.me/${getLiffId(page)}`;
}

/** 給 Bot 回覆用；未設定 env 時回傳 null，改走純文字 */
export function getLiffUrlIfConfigured(page: LiffPage): string | null {
  const id = getLiffIdOptional(page);
  return id ? `https://liff.line.me/${id}` : null;
}

/**
 * 會員中心沿用換罐 LIFF，避免為同一個會員流程維護另一個容易失效的 LIFF App。
 * view 參數會由 LINE 帶到既有換罐 endpoint，再由頁面切換成會員中心。
 */
export function getMemberCenterLiffUrlIfConfigured(): string | null {
  const id = getLiffIdOptional('refill') ?? getLiffIdOptional('register');
  return id ? `https://liff.line.me/${id}?view=profile` : null;
}

export function isLiffConfigured(): boolean {
  return Boolean(getLiffIdOptional('register'));
}
