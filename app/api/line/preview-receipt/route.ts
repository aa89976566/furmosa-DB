import { timeLineEvent, recordLineReply } from '@/lib/line/webhook-timing';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent, acceptSharedLineEvent } from '@/lib/line/webhook-dedupe';
import { runAfterReply } from '@/lib/line/defer';
import { begin, windowConfig, route, testBot, balanceCard, recipient, takeIssued, finishTrace } from '@/lib/line/preview-point-window';
import { receiptTapEvents, processReceiptTaps } from '@/lib/line/preview-point-trace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 12;
const respond = (status: number) => new Response(null, {status, headers: {'cache-control':'no-store'}});

export async function GET() {
  // Check access without sending messages.
  return respond(windowConfig() ? 204 : 410);
}

export async function POST(req: Request) {
  const start = performance.now();
  const started = Date.now();
  const cfg = windowConfig();
  if (!cfg) return respond(410);
  if (Number(req.headers.get('content-length')) > 65536) return respond(413);
  const raw = await req.text();
  if (raw.length > 65536 || !verifyLineSignature(raw, req.headers.get('x-line-signature'), cfg.secret)) return respond(401);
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
  const taps = receiptTapEvents(body.events,started,begin,reason => {
    console.info('preview-point skipped req=' + ref + ' reason=' + reason);
  });
  if (!taps.length) return respond(200);
  const ms = () => Math.round(performance.now()-start);
  // One lookup per envelope. Both claims are independent even when LINE
  // batches the two different taps or they arrive in the opposite order.
  const owner = recipient();
  let snapshot: ReturnType<typeof balanceCard> | undefined;
  runAfterReply(processReceiptTaps(taps, e => timeLineEvent(start,'postback',async mark => {
    const marker = ' source=' + e.receipt + ' req=' + ref;
    const arrivalMs = started-e.timestamp;
    console.info('preview-point parsed' + marker + ' arrivalMs=' + arrivalMs);
    let key: Awaited<ReturnType<typeof takeIssued>> = null;
    try {
      mark('handling');
      const uid = await owner;
      if (!uid || e.userId !== uid || !windowConfig()) {
        console.info('preview-point ignored' + marker + ' reason=scope');
        return 'handler_failed';
      }
      const authMs = ms();
      mark('claimStart');
      const before = ms();
      const event = 'preview-receipt:' + e.webhookEventId;
      if (!claimLineWebhookEvent(event) || !await acceptSharedLineEvent(event)) {
        console.info('preview-point ignored' + marker + ' reason=repeated-event');
        return 'duplicate';
      }
      key = await takeIssued(e.receipt,e.id,body.destination,uid);
      if (!key) {
        console.info('preview-point ignored' + marker + ' reason=unissued-or-consumed');
        return 'duplicate';
      }
      mark('claimed');
      const claimed = ms();
      console.info('preview-point receipt' + marker + ' claimMs=' + (claimed-before));
      snapshot ??= balanceCard(uid);
      const card = await snapshot;
      const ready = ms();
      mark('loaded');
      if (!card?.expected || !windowConfig()) {
        await finishTrace(key,'failed',{arrivalMs,authMs,cardMs:ready-claimed});
        console.info('preview-point rejected' + marker + ' reason=member-or-time');
        return 'handler_failed';
      }
      recordLineReply('start');
      const sent = await fetch(route + 'message/reply', {
        method:'POST', headers:{ Authorization:'Bearer '+cfg.token, 'Content-Type':'application/json' },
        body: JSON.stringify({replyToken:e.replyToken,messages:card.messages}),
        cache:'no-store', redirect:'error', signal:AbortSignal.timeout(4200),
      }).catch(()=>null);
      if (sent?.ok) recordLineReply('accepted');
      const state = sent?.ok ? 'accepted' : 'failed';
      const spans = {arrivalMs,authMs,claimMs:claimed-before,
        cardMs:ready-claimed,replyMs:ms()-ready,eventToResponseMs:Date.now()-e.timestamp};
      console.info('preview-point ' + state + marker + ' status=' + (sent?.status ?? 0) +
        ' verified=' + Number(card.expected) + ' ' + JSON.stringify(spans));
      const saved = await finishTrace(key,state,spans).catch(()=>false);
      if (!saved) console.warn('preview-point trace-write-failed' + marker);
      return sent?.ok ? 'handled' : 'handler_failed';
    } catch {
      console.warn('preview-point unavailable' + marker);
      if (key) await finishTrace(key,'failed',{ms:ms()}).catch(()=>{});
      return 'handler_failed';
    }
  }, e.timestamp), source => console.warn('preview-point unavailable source=' + source + ' req=' + ref)));
  return respond(200);
}
