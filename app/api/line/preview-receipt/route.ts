import { prisma } from '@/lib/prisma';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent } from '@/lib/line/webhook-dedupe';
import { parseLineUserText } from '@/lib/line/parse-message';
import { previewChatOrders, previewOrdersIntent } from '@/lib/line/refill-chat-orders';
import { testRefillId } from '@/lib/line/receipt-launch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;

// Temporary read-only acceptance for this single order on the isolated Preview.
// No general handler, retries, pushes, payment operations, or business writes.
const begin = Date.parse('2026-12-25T21:17:41Z');
const end = begin + 30 * 60_000;
const receipt = 'cmxqsytas0002yzwn1p5i4so6';
const testMember = 'furmosa-9903';
const route = 'https://api.line.me/v2/bot/';
const detail = 'https://liff.line.me/' + testRefillId + '?orderId=' + receipt;
const detailsData = 'jd=fm_refill_orders&receipt=' + receipt;
const respond = (status: number) => new Response(null, {status, headers: {'cache-control':'no-store'}});

function windowConfig() {
  if (!previewOrdersIntent('fm_refill_orders') || process.env.EXTERNAL_EFFECTS_MODE !== 'disabled' ||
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
      where: { id: receipt, customer: { customerId: testMember, lineUserId: { not: null } },
        status: 'completed', totalAmount: 129, merchant: { name: '好好寵物美容' } },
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
  const isDetail = e?.type === 'postback' && e.postback?.data === detailsData;
  const isQuery = e?.type === 'message' && e.message?.type === 'text' && e.message.id && e.message.text === '換罐訂單 4so6';
  if (body.events.length && (body.events.length !== 1 || e?.mode !== 'active' || (!isDetail && !isQuery) ||
      e.source?.type !== 'user' || typeof e.source.userId !== 'string' || !e.source.userId ||
      typeof e.replyToken !== 'string' || !e.replyToken || !e.webhookEventId || typeof e.webhookEventId !== 'string' ||
      e.deliveryContext?.isRedelivery !== false || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < begin || started - e.timestamp < -5000 || started - e.timestamp > 40000)) return respond(200);

  try {
    if (await testBot(cfg.token) !== body.destination) return respond(403);
    if (!body.events.length) {
      console.info('rf1216-chat verified');
      return respond(200);
    }
    if (!isDetail) {
      const cmd = parseLineUserText(e.message.text);
      if (cmd.kind !== 'menu_action' || cmd.action !== 'fm_refill_orders&tail=4so6') return respond(200);
    }
    if (!claimLineWebhookEvent('preview-receipt:' + e.webhookEventId)) return respond(200);
    const authAt = Date.now();
    const order = await prisma.refillOrder.findUnique({
      where: { id: receipt, customer: { customerId: testMember, lineUserId: e.source.userId },
        status: 'completed', totalAmount: 129, merchant: { name: '好好寵物美容' } },
      select: {id:true},
    });
    if (order?.id !== receipt) { console.info('rf1216-chat member mismatch'); return respond(200); }
    const readAt = Date.now();
    const messages = await previewChatOrders(e.source.userId, new URLSearchParams(isDetail ? detailsData : 'jd=fm_refill_orders&tail=4so6'));
    const card = messages?.[0];
    const tag = process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8);
    const expected = detail + (tag && /^[a-f0-9]{8}$/.test(tag) ? '&previewRun=' + tag : '');
    const actions: {type:string; uri?:string; label?:string; data?:string; displayText?:string}[] = [];
    const payload = JSON.stringify(card, (key, value) => {
      if (key === 'action') actions.push(value);
      return value;
    });
    if (messages?.length !== 1 || card?.type !== 'flex' || card.quickReply || card.contents.type !== 'bubble' ||
        card.altText !== (isDetail ? '已領取｜換罐明細' : '菜菜雞｜已領取') || !payload.includes('菜菜雞') ||
        !payload.includes('NT$129') || !payload.includes('好好寵物美容') || actions.length !== 1 ||
        (isDetail ? actions[0]?.type !== 'uri' || actions[0].label !== '開啟原單頁' || actions[0].uri !== expected
          : actions[0]?.type !== 'postback' || actions[0].label !== '查看詳情' ||
            actions[0].displayText !== '查看換罐明細 · 4so6' || actions[0].data !== detailsData)) {
      console.info('rf1216-chat card mismatch'); return respond(200);
    }
    if (!windowConfig() || Date.now() - e.timestamp > 45000) return respond(410);
    // Keep the ordinary full order link intact for the mobile redirect test.
    const sendAt = Date.now();
    const r = await fetch(route + 'message/reply', {
      method:'POST', headers:{ Authorization: 'Bearer ' + cfg.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({replyToken: e.replyToken, messages}),
      cache: 'no-store', redirect:'error', signal: AbortSignal.timeout(4200),
    });
    const done = Date.now();
    console.info('rf1216-chat ' + (isDetail ? 'detail' : 'receipt') + ' http=' + r.status + ' ingress=' + (started - e.timestamp) +
      ' bot=' + (authAt - started) + ' owner=' + (readAt - authAt) + ' card=' + (sendAt - readAt) +
      ' send=' + (done - sendAt) + ' server=' + (done - started) + ' elapsed=' + (done - e.timestamp));
    return respond(200);
  } catch { console.warn('rf1216-chat service unavailable'); return respond(503); }
}
