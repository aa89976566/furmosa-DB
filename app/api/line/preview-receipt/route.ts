import { prisma } from '@/lib/prisma';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent, acceptSharedLineEvent } from '@/lib/line/webhook-dedupe';
import { buildButtonMenuFlex } from '@/lib/line/flex-hubs';
import { WORLD_THEME } from '@/lib/line/card-theme';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;

// One private test member. No serial redemption, payment, coupon or order actions.
const begin = Date.parse('2026-12-28T00:41:52.743Z');
const end = begin + 30 * 60_000;
const testMember = 'furmosa-9903';
const route = 'https://api.line.me/v2/bot/';
const respond = (status: number) => new Response(null, {status, headers: {'cache-control':'no-store'}});

function windowConfig() {
  if (!isIsolatedPreview() || process.env.LINE_LOGIN_CHANNEL_ID?.trim() !== '2011004252' ||
      !previewOrdersIntent('fm_refill_orders') || process.env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
      !/^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? '') ||
      Date.now() < begin || Date.now() >= end) return null;
  const secret = process.env.LINE_PREVIEW_CHANNEL_SECRET?.trim();
  const token = process.env.LINE_PREVIEW_CHANNEL_ACCESS_TOKEN?.trim();
  return token && secret ? {secret, token} : null;
}

async function testBot(token: string): Promise<string | null> {
  const r = await fetch(route + 'info', { headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3200) });
  if (!r.ok) return null;
  const bot = await r.json();
  return bot?.basicId === '@333huqke' && typeof bot.userId === 'string' && bot.userId ? bot.userId : null;
}

export async function GET() {
  const config = windowConfig();
  if (!config) return respond(410);
  try {
    if (!await testBot(config.token)) return respond(503);
    const member = await prisma.customer.findUnique({ where: { customerId: testMember },
      select:{ id:true, lineUserId:true } });
    if (!member?.lineUserId) return respond(409);
    const current = (await readLinePointsCard(member.lineUserId)).member;
    return respond(current.state === 'member_ready' && current.customer.id === member.id &&
      current.customer.customerId === testMember && current.storeName === '好好寵物美容' ? 204 : 409);
  } catch { return respond(502); }
}

export async function POST(req: Request) {
  const started = Date.now();
  const cfg = windowConfig();
  if (!cfg) return respond(410);
  if (Number(req.headers.get('content-length')) > 16384) return respond(413);
  const raw = await req.text();
  if (raw.length > 16384 || !verifyLineSignature(raw, req.headers.get('x-line-signature'), cfg.secret)) {
    return respond(401);
  }
  let body;
  try { body = JSON.parse(raw); } catch { return respond(400); }
  if (!Array.isArray(body?.events) || !body.destination || typeof body.destination !== 'string') return respond(400);
  const e = body.events[0];
  const button = e?.type === 'postback' && e.postback?.data === 'jd=cp_points';
  const ask = e?.type === 'message' && e.message?.type === 'text' && e.message?.text === '點數測試';
  if (body.events.length && (body.events.length !== 1 || e?.mode !== 'active' || (!button && !ask) ||
      e.source?.type !== 'user' || typeof e.source.userId !== 'string' || !e.source.userId ||
      typeof e.replyToken !== 'string' || !e.replyToken || !e.webhookEventId || typeof e.webhookEventId !== 'string' ||
      e.deliveryContext?.isRedelivery !== false || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < begin || started - e.timestamp < -5000 || started - e.timestamp > 40000)) return respond(200);
  try {
    if (await testBot(cfg.token) !== body.destination) return respond(403);
    if (!body.events.length) return respond(200);
    const snapshot = await readLinePointsCard(e.source.userId);
    const m = snapshot.member;
    if (m.state !== 'member_ready' || m.customer.customerId !== testMember ||
        m.storeName !== '好好寵物美容' || m.lineUserId !== e.source.userId) return respond(200);
    const key = 'preview-points:' + e.webhookEventId;
    if (!claimLineWebhookEvent(key) || !await acceptSharedLineEvent(key)) return respond(200);
    const label = '查看我的點數';
    const messages = ask ? [buildButtonMenuFlex({
      altText: label, theme: WORLD_THEME.jar, title: '我的換罐點數',
      subtitle: '好好寵物美容', items: [{ label, style:'primary', height:'md',
        action:{ type:'postback', data:'jd=cp_points', displayText:label } }],
    })] : await memberEntryMessages(m,'savings',{points:snapshot});
    // The usual points card, without out-of-scope actions in this limited check.
    const card = messages[0];
    if (messages.length !== 1 || card?.type !== 'flex') return respond(503);
    if (button) {
      const bubble = card.contents as {footer?:unknown; styles?:{footer?:unknown}};
      delete bubble.footer;
      if (bubble.styles) delete bubble.styles.footer;
    }
    if (!windowConfig()) return respond(410);
    const payload = JSON.stringify({ replyToken:e.replyToken, messages });
    const sending = Date.now();
    const r = await fetch(route + 'message/reply', {
      method:'POST', headers:{ Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      body: payload, cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
    });
    console.info('rf1216-points ' + (ask ? 'button' : 'balance') + ' reply=' + r.status +
      ' arrival=' + (started-e.timestamp) + ' work=' + (sending-started) + ' elapsed=' + (Date.now()-e.timestamp));
    return respond(200);
  } catch { console.warn('rf1216-points service unavailable'); return respond(503); }
}
