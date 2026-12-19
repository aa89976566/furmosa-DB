import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { LineWebhookEvent } from './handle-event';
import type { LineReplyMessage } from './reply';
import { getLineChannelAccessToken } from './config';

// Disposable acceptance branch. No shared switch, push, retries or fallback.

type Step = 'balance' | 'list';
const context = new AsyncLocalStorage<{ token: string; step: Step; consumed: boolean; started: number; uid: string; memberChecked: boolean; loadingSent: boolean }>();
const begin = Date.parse('2026-12-19T12:19:12.535Z');
const deadline = begin + 30 * 60_000;
export function activeWindow() {
  return process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1219-mobile' &&
    process.env.APP_ENV === 'preview' && process.env.EXTERNAL_EFFECTS_MODE === 'disabled' &&
    Date.now() >= begin && Date.now() < deadline;
}

export async function testRecipient(destination?: string) {
  if (!activeWindow() || !destination) return false;
  try {
    const r = await fetch('https://api.line.me/v2/bot/info', {
      headers: { Authorization: 'Bearer ' + getLineChannelAccessToken() },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3200),
    });
    if (!r.ok) {
      console.warn('[test-bot] identity check failed', r.status);
      return false;
    }
    const data = await r.json();
    const matches = data.basicId === '@333huqke' && data.userId === destination;
    console.info('[test-bot] recipient matched', matches);
    return matches;
  } catch {
    console.warn('[test-bot] identity check unavailable');
    return false;
  }
}


export function testEvent(event: LineWebhookEvent): Step | null {
  if (!event || !activeWindow() || !('source' in event) || !event.replyToken ||
      !event.webhookEventId || event.source?.type !== 'user' || !event.source.userId) return null;
  const meta = event as {timestamp?: number; deliveryContext?: {isRedelivery?: boolean}};
  const age = Date.now() - (meta.timestamp ?? NaN);
  if (meta.deliveryContext?.isRedelivery !== false || !(age >= -5000 && age < 45000) ||
      createHash('sha256').update('rf1217-chat-only|' + event.source.userId).digest('hex') !== 'b2e6401abae6100230bad8bb01a689fad6362153ad8ab44491d1c1b9f537953d') return null;
  if (event.type === 'message' && event.message?.type === 'text' && event.message.id) {
    if (event.message.text === '查看我的點數') return 'balance';
    return null;
  }
  if (event.type !== 'postback') return null;
  const data = event.postback?.data;
  if (data === 'jd=cp_points') return 'balance';

  if (data === 'jd=cp_list') return 'list';

  return null;
}

export function inVerifiedTestEvent(token: string, step: Step, uid: string, handler: () => Promise<void>) {
  if (!activeWindow()) return;
  return context.run({ token, step, uid, memberChecked: false, loadingSent: false, consumed: false, started: Date.now() }, handler);
}

export function allowTestReply(token: string, messages: LineReplyMessage[]) {
  const s = context.getStore();
  if (!activeWindow() || !s || !s.memberChecked || s.consumed || !token || s.token !== token ||
      messages.length !== 1 || messages[0].quickReply) return false;
  const m = messages[0];
  if (m.type !== 'flex' || m.altText !== (s.step === 'balance' ? '點數折價券' : '我的折價券')) return false;
  s.consumed = true;
  console.info('[test-bot] ready', s.step, Date.now() - s.started);
  return true;
}

export function checkReadMember(uid: string, member: import('./member-context').LineMemberContext) {
  const s = context.getStore();
  if (!s) return;
  if (!activeWindow() || s.uid !== uid || member.state !== 'member_ready' ||
      !member.storeId || member.customer.customerId !== 'furmosa-9903' ||
      member.storeName !== '好好寵物美容') throw new Error('test member mismatch');
  s.memberChecked = true;
  console.info('[test-bot] verified', s.step);
}

export function showTestLoading(uid: string) {
  const s = context.getStore();
  if (!activeWindow() || !s || s.uid !== uid || s.loadingSent || s.consumed) return false;
  s.loadingSent = true;
  return true;
}
