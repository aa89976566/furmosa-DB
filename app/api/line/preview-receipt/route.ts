import { timeLineEvent, recordLineReply } from '@/lib/line/webhook-timing';
import { prisma } from '@/lib/prisma';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent, acceptSharedLineEvent } from '@/lib/line/webhook-dedupe';
import { readLinePointsCard } from '@/lib/line/member-context';
import { memberEntryMessages } from '@/lib/line/member-entry';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;

// One private test member. No serial redemption, payment, coupon or order actions.
const begin = Date.parse('2026-12-28T01:07:47.148Z');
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

// Use the very same snapshot and Flex renderer for the read-only warm-up and the private tap.
async function pointsCard(uid: string) {
  const snapshot = await readLinePointsCard(uid);
  const m = snapshot.member;
  if (m.state !== 'member_ready' || m.customer.customerId !== testMember ||
      m.storeName !== '好好寵物美容' || m.lineUserId !== uid) return null;
  const messages = await memberEntryMessages(m, 'savings', { points: snapshot });
  const card = messages[0];
  if (messages.length !== 1 || card?.type !== 'flex' || card.altText !== '點數折價券') return null;
  const bubble = card.contents as {footer?:unknown; styles?:{footer?:unknown}};
  delete bubble.footer;
  if (bubble.styles) delete bubble.styles.footer;
  const view = JSON.stringify(card);
  if (!view.includes('本店目前點數：' + snapshot.storePointsBalance + ' 點') ||
      !view.includes('全部點數：' + snapshot.pointsBalance + ' 點')) return null;
  return { messages, expected: snapshot.storePointsBalance === 2 && snapshot.pointsBalance === 2 &&
    view.includes('8 點') && view.includes('NT$200') };
}

export async function GET() {
  const start = performance.now();
  const config = windowConfig();
  if (!config) return respond(410);
  try {
    let code = 409;
    await timeLineEvent(start, 'preflight', async mark => {
      mark('handling');
      const [bot, member] = await Promise.all([
        testBot(config.token),
        prisma.customer.findUnique({ where: { customerId: testMember }, select: {lineUserId:true} }),
      ]);
      if (!bot || !member?.lineUserId) return 'handler_failed';
      const verified = performance.now();
      const card = await pointsCard(member.lineUserId);
      if (!card || !card.expected) return 'handler_failed';
      code = 204;
      console.info('rf1216-tap preflight verified=1 setupMs=' + Math.round(verified-start) +
        ' cardMs=' + Math.round(performance.now()-verified) + ' totalMs=' + Math.round(performance.now()-start));
      return 'handled';
    });
    return respond(code);
  } catch { return respond(502); }
}

export async function POST(req: Request) {
  const start = performance.now();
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
  if (body.events.length && (body.events.length !== 1 || e?.mode !== 'active' ||
      e.type !== 'postback' || e.postback?.data !== 'jd=cp_points' ||
      e.source?.type !== 'user' || typeof e.source.userId !== 'string' || !e.source.userId ||
      typeof e.replyToken !== 'string' || !e.replyToken || !e.webhookEventId || typeof e.webhookEventId !== 'string' ||
      e.deliveryContext?.isRedelivery !== false || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < begin || started - e.timestamp < -5000 || started - e.timestamp > 40000)) {
    console.info('rf1216-tap ignored out-of-scope');
    return respond(200);
  }
  try {
    if (!body.events.length) return respond(await testBot(cfg.token) === body.destination ? 200 : 403);
    let status = 200;
    await timeLineEvent(start, 'postback', async mark => {
      const ms = () => Math.round(performance.now() - start);
      mark('handling');
      const [bot, card] = await Promise.all([
        testBot(cfg.token).then(id => ({ id, at: ms() })),
        pointsCard(e.source.userId).then(result => ({ result, at: ms() })),
      ]);
      if (bot.id !== body.destination || !card.result) {
        console.info('rf1216-tap ignored identity');
        return 'handler_failed';
      }
      const key = 'preview-points:' + e.webhookEventId;
      mark('claimStart');
      const claim = ms();
      if (!claimLineWebhookEvent(key) || !await acceptSharedLineEvent(key)) return 'duplicate';
      mark('claimed');
      const receiptMs = ms() - claim;
      if (!windowConfig()) { status = 410; return 'handler_failed'; }
      const payload = JSON.stringify({ replyToken:e.replyToken, messages:card.result.messages });
      const sending = ms();
      recordLineReply('start');
      const r = await fetch(route + 'message/reply', {
        method:'POST', headers:{ Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
        body: payload, cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
      });
      if (r.ok) recordLineReply('accepted');
      console.info('rf1216-tap balance reply=' + r.status + ' verified=' + Number(card.result.expected) +
        ' arrivalMs=' + (started-e.timestamp) + ' botMs=' + bot.at + ' cardMs=' + card.at +
        ' receiptMs=' + receiptMs + ' sendMs=' + (ms()-sending) + ' eventToResponseMs=' + (Date.now()-e.timestamp));
      return r.ok ? 'handled' : 'handler_failed';
    }, e.timestamp);
    return respond(status);
  } catch { console.warn('rf1216-tap service unavailable'); return respond(503); }
}
