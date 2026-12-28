import { timeLineEvent, recordLineReply } from '@/lib/line/webhook-timing';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent } from '@/lib/line/webhook-dedupe';
import { runAfterReply } from '@/lib/line/defer';
import { begin, windowConfig, route, testBot, balanceCard, prepareCard, takeIssued, finishTrace } from '@/lib/line/preview-point-window';
import { newPreviewPointCardId, readPreviewPointTap, takePreviewPointCard } from '@/lib/line/preview-point-trace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;
const respond = (status: number) => new Response(null, {status, headers: {'cache-control':'no-store'}});

export async function GET() {
  const cfg = windowConfig();
  if (!cfg) return respond(410);
  const start = performance.now();
  const id = newPreviewPointCardId();
  try {
    let code = 409;
    await timeLineEvent(start,'preflight',async mark=>{
      mark('handling');
      if (!await testBot(cfg.token) || !await prepareCard(cfg.token, id)) return 'handler_failed';
      console.info('preview-point preflight card=' + id + ' validated=1 elapsedMs=' + Math.round(performance.now()-start));
      code = 204;
      return 'handled';
    });
    return respond(code);
  } catch { console.warn('preview-point preflight unavailable'); return respond(502); }
}

export async function POST(req: Request) {
  const start = performance.now();
  const started = Date.now();
  const cfg = windowConfig();
  if (!cfg) return respond(410);
  if (Number(req.headers.get('content-length')) > 16384) return respond(413);
  const raw = await req.text();
  if (raw.length > 16384 || !verifyLineSignature(raw, req.headers.get('x-line-signature'), cfg.secret)) return respond(401);
  let body;
  try { body = JSON.parse(raw); } catch { return respond(400); }
  if (!Array.isArray(body?.events) || !body.destination || typeof body.destination !== 'string') return respond(400);
  const rtag = req.headers.get('x-preview-request') ?? '';
  const ref = /^[a-f0-9]{12}$/.test(rtag) ? rtag : 'direct';
  if (!body.events.length) {
    const ok = await testBot(cfg.token).catch(()=>null) === body.destination;
    console.info('preview-point verify req=' + ref + ' verified=' + Number(ok));
    return respond(ok ? 200 : 403);
  }
  const e = body.events[0];
  const id = readPreviewPointTap(e?.postback?.data);
  if (!id || body.events.length !== 1 || e?.mode !== 'active' || e.type !== 'postback' ||
      e.source?.type !== 'user' || typeof e.source.userId !== 'string' || !e.source.userId ||
      typeof e.replyToken !== 'string' || !e.replyToken || !e.webhookEventId || typeof e.webhookEventId !== 'string' ||
      e.deliveryContext?.isRedelivery !== false || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < begin || started - e.timestamp < -1000 || started - e.timestamp > 60000) {
    console.info('preview-point ignored req=' + ref);
    return respond(200);
  }
  const marker = ' card=' + id + ' req=' + ref;
  const ms = () => Math.round(performance.now()-start);
  console.info('preview-point receipt' + marker + ' arrivalMs=' + (started-e.timestamp));
  // Complete the private reply on the same invocation without holding LINE's acknowledgement open.
  runAfterReply(timeLineEvent(start,'postback',async mark=>{
    try {
      mark('handling');
      const [bot, card] = await Promise.all([
        testBot(cfg.token).then(value=>({value,at:ms()})),
        balanceCard(e.source.userId,id).then(value=>({value,at:ms()})),
      ]);
      if (bot.value !== body.destination || !card.value || !windowConfig()) {
        console.info('preview-point ineligible' + marker);
        return 'handler_failed';
      }
      mark('claimStart');
      const before = ms();
      if (!claimLineWebhookEvent('preview-points:' + e.webhookEventId) || !await takePreviewPointCard(id, takeIssued)) {
        console.info('preview-point stale-or-repeat' + marker);
        return 'duplicate';
      }
      mark('claimed');
      const claimed = ms();
      if (!windowConfig()) return 'handler_failed';
      const payload = JSON.stringify({ replyToken:e.replyToken, messages:card.value.messages });
      recordLineReply('start');
      const sent = await fetch(route + 'message/reply', {
        method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json' },
        body: payload, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(4200),
      }).catch(()=>null);
      if (sent?.ok) recordLineReply('accepted');
      const state = sent?.ok ? 'accepted' : 'failed';
      const spans = {arrivalMs:started-e.timestamp, botMs:bot.at, cardMs:card.at, claimMs:claimed-before,
        replyMs:ms()-claimed, eventToResponseMs:Date.now()-e.timestamp};
      console.info('preview-point ' + state + marker + ' status=' + (sent?.status ?? 0) +
        ' verified=' + Number(card.value.expected) + ' ' + JSON.stringify(spans));
      await finishTrace(id,state,spans);
      return sent?.ok ? 'handled' : 'handler_failed';
    } catch { console.warn('preview-point unavailable' + marker); return 'handler_failed'; }
  }, e.timestamp));
  return respond(200);
}
