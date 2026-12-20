import type { LineShopListing } from '@/lib/line/shop-catalog';
import { prisma } from '@/lib/prisma';

export type RegisterResumeAfter = 'enter_code' | 'profile' | 'refill' | 'savings';

export type RegisterDraft = {
  signupStore?: string | null;
  name?: string;
  phone?: string | null;
  petSpecies?: string | null;
  petSpeciesOther?: string | null;
  petName?: string | null;
  petBreed?: string | null;
  petAgeYears?: number | null;
  petBirthday?: string | null;
  /** 開戶完成後自動接回的下一步（例：從輸入序號閘道進來） */
  resumeAfter?: RegisterResumeAfter | null;
  /** 只由已驗證的聊天室建立，舊選店按鈕不可補綁另一個對話。 */
  completeStoreFor?: string;
  pickerKey?: string;
  /** 各步驟最後一次提示時間（ISO），24 小時內不重複追問 */
  stepPromptAt?: Partial<Record<string, string>>;
};

export type JibaUnboxDraft = {
  phase?: string;
  applicationId?: string;
};

export type LineShopCartItem = {
  productId: string;
  title: string;
  variantId: string;
  variantTitle: string;
  price: number;
  quantity: number;
  imageUrl?: string | null;
  category?: LineShopListing;
};

export type LineShopDraft = {
  items: LineShopCartItem[];
  checkoutKey?: string;
  checkoutHintStep?: string;
  editingCheckoutField?: 'name' | 'phone' | 'destination';
  shippingMode?: 'home' | '711';
  recipientName?: string;
  phone?: string;
  addressOrStore?: string;
  storeId?: string;
  orderId?: string;
  orderNumber?: string;
};

export type LineChatFlow = 'register' | 'jiba_unbox' | 'shop';

export type LineChatPayload = RegisterDraft | JibaUnboxDraft | LineShopDraft;

/** 未完成流程超過此時間視為過期，不再攔截一般訊息 */
export const REGISTER_SESSION_TTL_MS = 30 * 60 * 1000;

/** 開箱／開戶對一般文字的攔截視窗，避免舊流程長時間搶走新對話。 */
export const LINE_CAPTURE_WINDOW_MS = 30 * 60 * 1000;

export function isLineSessionRecent(
  session: { updatedAt: Date },
  now: Date = new Date(),
): boolean {
  const age = now.getTime() - session.updatedAt.getTime();
  return age >= 0 && age <= LINE_CAPTURE_WINDOW_MS;
}

export function isRegisterSessionExpired(
  session: { updatedAt: Date },
  now: Date = new Date(),
): boolean {
  return now.getTime() - session.updatedAt.getTime() > REGISTER_SESSION_TTL_MS;
}

export async function getLineChatSession(lineUserId: string) {
  return prisma.lineChatSession.findUnique({ where: { lineUserId } });
}

// A registration or unboxing interlude shares the existing session row. Keep
// only one cart, with its own clock. Never put registration fields in the cart.
const LINE_SHOP_CART_TTL_MS = 24 * 60 * 60 * 1000;
type ChatSession = NonNullable<Awaited<ReturnType<typeof getLineChatSession>>>;
type SavedCart = { step: string; updatedMs: number; payload: string };

function pausedCartStep(step: string) {
  return step === 'CART' || step.startsWith('PAUSED_') ? step : `PAUSED_${step}`;
}

export function isShopCartExpired(updatedMs: number) {
  const age = Date.now() - updatedMs;
  return age < 0 || age > LINE_SHOP_CART_TTL_MS;
}

function savedCart(session: ChatSession): SavedCart | undefined {
  let cart: SavedCart | undefined;
  if (session.flow === 'shop') {
    cart = { step: pausedCartStep(session.step), updatedMs: session.updatedAt.getTime(), payload: session.payload };
  } else {
    try {
      cart = JSON.parse(session.payload)?.savedCart;
    } catch {
      return;
    }
  }
  if (!cart || typeof cart.step !== 'string' || typeof cart.payload !== 'string' || !Number.isFinite(cart.updatedMs)) return;
  if (isShopCartExpired(cart.updatedMs)) {
    return { step: 'CART', updatedMs: cart.updatedMs, payload: '{"items":[]}' };
  }
  return cart;
}

function sessionVersion(session: ChatSession) {
  const { lineUserId, flow, step, updatedAt, payload } = session;
  return { lineUserId, flow, step, updatedAt, payload };
}

// A staff conversation occupies the same slot as other flows. Do not retain
// its message text, create a customer, or extend any prior collection window.
type SupportPause = {
  savedCart?: SavedCart;
  signup?: { step: string; updatedMs: number; draft: RegisterDraft };
};

export async function beginStaffConversation(lineUserId: string) {
  const current = await getLineChatSession(lineUserId);
  if (current?.flow === 'support') return;
  const pause: SupportPause = { savedCart: current ? savedCart(current) : undefined };
  if (current?.flow === 'register' && isLineSessionRecent(current)) {
    pause.signup = {
      step: current.step, updatedMs: current.updatedAt.getTime(), draft: parseRegisterDraft(current.payload),
    };
  }
  const data = {
    flow: 'support', step: pause.savedCart?.step ?? 'INBOX', payload: JSON.stringify(pause),
  };
  if (!current) {
    await prisma.lineChatSession.create({ data: { lineUserId, ...data } });
    return;
  }
  const result = await prisma.lineChatSession.updateMany({
    where: sessionVersion(current), data: { ...data, updatedAt: current.updatedAt },
  });
  if (result.count !== 1) throw Error('conversation changed');
}

export async function leaveStaffConversation(lineUserId: string) {
  const current = await getLineChatSession(lineUserId);
  if (current?.flow !== 'support') return 'inactive';
  const { signup } = JSON.parse(current.payload) as SupportPause;
  if (signup && isLineSessionRecent({ updatedAt: new Date(signup.updatedMs) })) {
    const data = {
      flow: 'register', step: signup.step, updatedAt: new Date(signup.updatedMs),
      payload: JSON.stringify({ ...signup.draft, savedCart: savedCart(current) }),
    };
    const result = await prisma.lineChatSession.updateMany({ where: sessionVersion(current), data });
    if (result.count !== 1) throw Error('conversation changed');
    return 'register';
  }
  if (await restoreSavedCart(current)) return 'cart';
  const result = await prisma.lineChatSession.deleteMany({ where: sessionVersion(current) });
  if (result.count !== 1) throw Error('conversation changed');
  return signup ? 'expired' : 'menu';
}

export async function upsertLineChatSession(
  lineUserId: string,
  flow: LineChatFlow,
  step: string,
  payload: LineChatPayload,
) {
  if (flow !== 'shop') {
    const current = await getLineChatSession(lineUserId);
    if (flow === 'jiba_unbox') {
      if (current?.flow === 'register') return null;
      if (current?.flow === 'support') return null;
      if (current?.flow === 'shop' && current.step !== 'CART' && !current.step.startsWith('PAUSED_')) return null;
    }
    const data = { flow, step, payload: JSON.stringify({ ...payload, savedCart: current ? savedCart(current) : undefined }) };
    // A delayed campaign reply must not replace a more recent cart or registration.
    if (!current) return prisma.lineChatSession.create({ data: { lineUserId, ...data } });
    const updated = await prisma.lineChatSession.updateMany({ where: sessionVersion(current), data });
    if (updated.count !== 1 && flow === 'register') throw new Error('對話已更新，請重新開啟會員中心。');
    return updated;
  }
  const data = { flow, step, payload: JSON.stringify(payload) };
  return prisma.lineChatSession.upsert({
    where: { lineUserId }, create: { lineUserId, ...data }, update: data,
  });
}

/** 避免開箱背景寫入蓋掉正在輸入的註冊或購物對話。 */
export async function upsertJibaLineChatSessionIfIdle(
  lineUserId: string,
  step: string,
  payload: JibaUnboxDraft,
) {
  return upsertLineChatSession(lineUserId, 'jiba_unbox', step, payload);
}

export async function restoreSavedCart(session: ChatSession) {
  const saved = savedCart(session);
  if (!saved) return null;
  if (session.flow === 'shop' && session.step === saved.step && session.payload === saved.payload) return session;
  const data = { flow: 'shop', step: saved.step, payload: saved.payload, updatedAt: new Date(saved.updatedMs) };
  const changed = await prisma.lineChatSession.updateMany({ where: sessionVersion(session), data });
  if (changed.count !== 1) throw new Error('對話已更新，請重新開啟購物車。');
  return { ...session, ...data };
}

export async function clearLineChatSession(lineUserId: string) {
  const current = await getLineChatSession(lineUserId);
  if (!current) return;
  if (!await restoreSavedCart(current)) {
    await prisma.lineChatSession.deleteMany({ where: sessionVersion(current) });
  }
}

export function parseRegisterDraft(payload: string): RegisterDraft {
  try {
    const parsed = JSON.parse(payload) as RegisterDraft & { savedCart?: SavedCart };
    delete parsed.savedCart;
    return parsed;
  } catch {
    return {};
  }
}

export function parseLineShopDraft(payload: string): LineShopDraft {
  try {
    const parsed = JSON.parse(payload) as Partial<LineShopDraft>;
    return { ...parsed, items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { items: [] };
  }
}
