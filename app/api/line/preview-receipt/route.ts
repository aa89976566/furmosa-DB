import { timeLineEvent, recordLineReply } from '@/lib/line/webhook-timing';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent } from '@/lib/line/webhook-dedupe';
import { runAfterReply } from '@/lib/line/defer';
import { begin, windowConfig, route, testBot, balanceCard, recipient, takeIssued, finishTrace } from '@/lib/line/preview-point-window';
import { pointMessageEvents, takePreviewPointCard } from '@/lib/line/preview-point-trace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;
const respond = (status: number) => new Response(null, {status, headers: {'cache-control':'no-store'}});

export async function GET() {
  // The relay may check access on each call. Validate cards only before issuing.
  return respond(windowConfig() ? 204 : 410);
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
  console.info('preview-point signed req=' + ref + ' count=' + body.events.length);
  if (!body.events.length) {
    const ok = await testBot(cfg.token).catch(()=>null) === body.destination;
    console.info('preview-point verify req=' + ref + ' verified=' + Number(ok));
    return respond(ok ? 200 : 403);
  }
  const events = pointMessageEvents(body.events, started, begin,
    why => console.info('preview-point ignored req=' + ref + ' reason=' + why));
  if (!events.length) return respond(200);
  const ms = () => Math.round(performance.now()-start);
  for (const e of events) {
    console.info('preview-point parsed req=' + ref + ' arrivalMs=' + (started-e.timestamp));
  }
  // Check a private conversation and the exact recipient before consuming the card.
  // Never send the text, user ID, webhook ID or reply token to diagnostics.
  runAfterReply(timeLineEvent(start,'message',async mark=>{
    let claimedId: string | null = null;
    try {
      mark('handling');
      const [bot, uid] = await Promise.all([testBot(cfg.token), recipient()]);
      if (!uid || bot !== body.destination || !windowConfig()) {
        console.info('preview-point rejected req=' + ref + ' reason=scope');
        return 'handler_failed';
      }
      const authMs = ms();
      for (const e of events) {
        if (e.userId !== uid) {
          console.info('preview-point ignored req=' + ref + ' reason=recipient');
          continue;
        }
        const {id} = e;
        mark('claimStart');
        const before = ms();
        if (!claimLineWebhookEvent('preview-points:' + e.webhookEventId) ||
            !await takePreviewPointCard(id, takeIssued)) {
          console.info('preview-point ignored req=' + ref + ' reason=unissued-or-duplicate');
          continue;
        }
        claimedId = id;
        const marker = ' card=' + id + ' req=' + ref;
        mark('claimed');
        const claimed = ms();
        console.info('preview-point receipt' + marker + ' arrivalMs=' + (started-e.timestamp) + ' claimMs=' + (claimed-before));
        const card = await balanceCard(uid,id);
        const ready = ms();
        if (!card || !windowConfig()) {
          await finishTrace(id,'failed',{authMs,cardMs:ready-claimed});
          console.info('preview-point rejected' + marker + ' reason=member-or-time');
          return 'handler_failed';
        }
        const payload = JSON.stringify({ replyToken:e.replyToken, messages:card.messages });
        recordLineReply('start');
        const sent = await fetch(route + 'message/reply', {
          method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json' },
          body: payload, cache:'no-store', redirect:'error', signal:AbortSignal.timeout(4200),
        }).catch(()=>null);
        if (sent?.ok) recordLineReply('accepted');
        const state = sent?.ok ? 'accepted' : 'failed';
        const spans = {arrivalMs:started-e.timestamp,authMs,claimMs:claimed-before,
          cardMs:ready-claimed,replyMs:ms()-ready,eventToResponseMs:Date.now()-e.timestamp};
        console.info('preview-point ' + state + marker + ' status=' + (sent?.status ?? 0) +
          ' verified=' + Number(card.expected) + ' ' + JSON.stringify(spans));
        claimedId = null;
        await finishTrace(id,state,spans);
        return sent?.ok ? 'handled' : 'handler_failed';
      }
      return 'duplicate';
    } catch {
      console.warn('preview-point unavailable req=' + ref);
      if (claimedId) await finishTrace(claimedId,'failed',{ms:ms()}).catch(()=>{});
      return 'handler_failed';
    }
  }, events.length === 1 ? events[0].timestamp : undefined));
  return respond(200);
}
