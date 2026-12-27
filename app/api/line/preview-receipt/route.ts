import { prisma } from '@/lib/prisma';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent, acceptSharedLineEvent } from '@/lib/line/webhook-dedupe';
import { parseLineUserText } from '@/lib/line/parse-message';
import { getMemberStorePointsBalance } from '@/lib/jar-exchange/store-points';
import { redeemJarCode } from '@/lib/jar-exchange/redeem-code';
import { buildJarAlreadyCreditedFlex, buildJarSuccessFlex } from '@/lib/line/flex-hubs';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';
import { previewOrdersIntent, testRefillId } from '@/lib/line/receipt-launch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;

// Temporary LINE serial check. Only the exact delivered jar can enter the normal redemption transaction.
const begin = Date.parse('2026-12-27T22:12:57.000Z');
const end = begin + 30 * 60_000;
const receipt = 'cmy6co9t50002kwfieowmirvi';
const testMember = 'furmosa-9903';
const route = 'https://api.line.me/v2/bot/';
const profile = 'https://liff.line.me/' + testRefillId + '?view=profile';
const delivered = {
  id: receipt, merchantId: 'merchant_haohao', merchant: { name: '好好寵物美容' },
  status: 'completed', totalAmount: 129, orderType: 'first', paidAt: { not: null },
  deliveredQuantity: 1, deliveredFlavour: { name: '菜菜雞' }, completedAt: { not: null },
};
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
    const order = await prisma.refillOrder.findUnique({
      where: { ...delivered, customer: { customerId: testMember, lineUserId: { not: null } }, newContainerSerial: { not: null } },
      select: {id:true},
    });
    return respond(order?.id === receipt ? 204 : 409);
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
  if (body.events.length && (body.events.length !== 1 || e?.mode !== 'active' ||
      e.type !== 'message' || e.message?.type !== 'text' || !e.message.id ||
      typeof e.message.text !== 'string' || !/^\d{8}$/.test(e.message.text) ||
      e.source?.type !== 'user' || typeof e.source.userId !== 'string' || !e.source.userId ||
      typeof e.replyToken !== 'string' || !e.replyToken || !e.webhookEventId || typeof e.webhookEventId !== 'string' ||
      e.deliveryContext?.isRedelivery !== false || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < begin || started - e.timestamp < -5000 || started - e.timestamp > 40000)) return respond(200);
  try {
    if (await testBot(cfg.token) !== body.destination) return respond(403);
    if (!body.events.length) return respond(200);
    const parsed = parseLineUserText(e.message.text);
    if (parsed.kind !== 'jar_code' || parsed.code !== e.message.text) return respond(200);
    const order = await prisma.refillOrder.findUnique({
      where: { ...delivered, customer: { customerId: testMember, lineUserId: e.source.userId },
        newContainerSerial: parsed.code },
      select: { id: true, customerId: true },
    });
    if (order?.id !== receipt || !order.customerId) return respond(200);
    const eventId = 'preview-receipt:' + e.webhookEventId;
    if (!claimLineWebhookEvent(eventId) || !await acceptSharedLineEvent(eventId)) return respond(200);
    if (!windowConfig()) return respond(410);
    const outcome = await redeemJarCode(order.customerId, parsed.code, {refillOrderId: order.id});
    const card = outcome.ok
      ? buildJarSuccessFlex({ pointsEarned: outcome.pointsEarned, pointsBalance: outcome.balanceAfter })
      : outcome.alreadyCredited
        ? buildJarAlreadyCreditedFlex(await getMemberStorePointsBalance(prisma, order.customerId))
        : { type: 'text', text: outcome.error };
    const label = outcome.ok ? 'credited' : outcome.alreadyCredited ? 'repeat' : 'review';
    if (!windowConfig()) return respond(410);
    // Link directly to the test member centre. No other bot actions are enabled.
    const payload = JSON.stringify({ replyToken: e.replyToken, messages: [card] }, (k, v) =>
      k === 'action' && v?.type === 'postback' && v.data === 'jd=cp_points'
        ? { type: 'uri', label: '查看我的點數', uri: profile } : v);
    const r = await fetch(route + 'message/reply', {
      method:'POST', headers:{ Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      body: payload, cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
    });
    console.info('rf1216-serial ' + label + ' reply=' + r.status + ' elapsed=' + (Date.now() - e.timestamp));
    return respond(200);
  } catch { console.warn('rf1216-serial service unavailable'); return respond(503); }
}
