import { NextResponse } from 'next/server';
import {
  getLineChannelSecret,
  getLineWebhookEnvChecks,
  isLineWebhookConfigured,
} from '@/lib/line/config';
import { runAfterReply } from '@/lib/line/defer';
import type { LineWebhookEvent } from '@/lib/line/handle-event';
import { showLineLoadingAnimation } from '@/lib/line/loading';
import { replyLineFallback } from '@/lib/line/reply';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { acceptSharedLineEvent, claimLineWebhookEvent, releaseLineWebhookEvent } from '@/lib/line/webhook-dedupe';
import { hasAcceptedLineReply, timeLineEvent } from '@/lib/line/webhook-timing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** 開箱報名等路徑含多段 DB；給足時間避免中途被殺 */
export const maxDuration = 30;

function eventUserId(event: LineWebhookEvent): string | undefined {
  if (!('source' in event) || !event.source || typeof event.source !== 'object') {
    return undefined;
  }
  const uid = (event.source as { userId?: string }).userId;
  return typeof uid === 'string' ? uid : undefined;
}

function eventReplyToken(event: LineWebhookEvent): string | undefined {
  return 'replyToken' in event && typeof event.replyToken === 'string'
    ? event.replyToken
    : undefined;
}

const FAST_SHOP_ACTION_RE = /^(?:線上購物|逛商品|購物|商城|買東西|逛零食|零食點心|逛玩具|玩具用品|逛禮品|禮品選物|禮品|逛生活用品|生活用品|日常用品|逛全部|全部商品)$/i;

function shouldShowLoading(event: LineWebhookEvent): boolean {
  if (event.type !== 'message') return event.type === 'postback';
  if (!('message' in event) || event.message?.type !== 'text') return true;
  return !FAST_SHOP_ACTION_RE.test(event.message.text?.trim() ?? '');
}

// Node exposes some CommonJS bundles under default only.
type HandlerModule = typeof import('@/lib/line/handle-event');
function getHandler(module: HandlerModule & { default?: HandlerModule }) {
  return module.handleLineWebhookEvent ?? module.default?.handleLineWebhookEvent;
}

function processLineWebhookEvent(event: LineWebhookEvent, eventId: string | undefined, started: number): Promise<void> {
  return timeLineEvent(started, event.type, async mark => {
    if (!eventId) {
      await replyLineFallback(eventReplyToken(event), '這次操作資料不完整，請重新點一次。');
      return 'claim_failed';
    }
    // Load the conversation modules while the durable receipt is in flight.
    // Even on an import failure or redelivery, only the winner may reply.
    mark('claimStart');
    const claim = acceptSharedLineEvent(eventId);
    const handler = import('@/lib/line/handle-event').then(module => {
      mark('loaded');
      return getHandler(module);
    }).catch(() => undefined);
    try {
      const acquired = await claim;
      mark('claimed');
      if (!acquired) return 'duplicate';
    } catch {
      mark('claimed');
      // No handler ran. A new attempt can check the same receipt safely.
      releaseLineWebhookEvent(eventId);
      await replyLineFallback(eventReplyToken(event), '目前無法處理，請稍後再試。');
      return 'claim_failed';
    }
    if (shouldShowLoading(event)) {
      const uid = eventUserId(event);
      if (uid) runAfterReply(showLineLoadingAnimation(uid, 20));
    }
    try {
      const handleLineWebhookEvent = await handler;
      if (!handleLineWebhookEvent) throw new Error('LINE handler unavailable');
      mark('handling');
      await handleLineWebhookEvent(event);
      return 'handled';
    } catch {
      // A committed write may precede a failed reply. Never run it twice.
      if (!hasAcceptedLineReply()) {
        await replyLineFallback(eventReplyToken(event), '目前無法確認操作結果，請先查看會員中心或我的訂單，勿重複付款或兌換。');
      }
      return 'handler_failed';
    }
  }, 'timestamp' in event ? event.timestamp : undefined);
}

export async function POST(req: Request) {
  const started = performance.now();
  if (!isLineWebhookConfigured()) {
    return NextResponse.json({ error: 'LINE webhook 未設定' }, { status: 503 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get('x-line-signature');

  let secret: string;
  try {
    secret = getLineChannelSecret();
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : '設定錯誤' },
      { status: 503 },
    );
  }

  if (!verifyLineSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: '簽章驗證失敗' }, { status: 401 });
  }

  let payload: { events?: LineWebhookEvent[] };
  try {
    payload = JSON.parse(rawBody) as { events?: LineWebhookEvent[] };
  } catch {
    return NextResponse.json({ error: 'JSON 格式錯誤' }, { status: 400 });
  }

  const events = payload?.events ?? [];
  if (!Array.isArray(events)) return NextResponse.json({ error: '事件格式錯誤' }, { status: 400 });

  // LINE 只給 webhook 很短的回應時間。先確認簽章與事件格式、領取去重鎖，
  // 再立即回 200；回覆訊息與資料庫工作在同一個程序的背景 task 內完成。
  for (const event of events) {
    if (!event || !['message', 'postback', 'follow'].includes(event.type)) continue;
    const eventId = 'webhookEventId' in event && typeof event.webhookEventId === 'string' && event.webhookEventId.trim()
      ? 'event:' + event.webhookEventId.trim()
      : 'message' in event && event.message?.id ? 'message:' + event.message.id : undefined;
    if (!claimLineWebhookEvent(eventId)) {
      console.info('[line/webhook] duplicate event skipped');
      continue;
    }
    runAfterReply(processLineWebhookEvent(event, eventId, started));
  }

  return NextResponse.json({ ok: true });
}

export async function GET() {
  // 暖機：連一次 DB，減少下一則 webhook 冷啟動＋連線池開銷
  runAfterReply(
    (async () => {
      try {
        const { prisma } = await import('@/lib/prisma');
        await Promise.all([prisma.$queryRaw`SELECT 1`, import('@/lib/line/handle-event')]);
      } catch (err) {
        console.error('[line/webhook] warmup failed');
      }
    })(),
  );
  return NextResponse.json({
    ok: true,
    message: '匠寵 LINE Webhook（請在 LINE Developers 使用 POST）',
    configured: isLineWebhookConfigured(),
    checks: getLineWebhookEnvChecks(),
    warm: true,
  });
}
