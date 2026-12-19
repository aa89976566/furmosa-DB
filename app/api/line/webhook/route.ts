import { NextResponse } from 'next/server';
import {
  getLineChannelSecret,
  getLineWebhookEnvChecks,
  isLineWebhookConfigured,
} from '@/lib/line/config';
import { runAfterReply } from '@/lib/line/defer';
import { handleLineWebhookEvent, type LineWebhookEvent } from '@/lib/line/handle-event';
import { showLineLoadingAnimation } from '@/lib/line/loading';
import { replyLineFallback } from '@/lib/line/reply';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { inVerifiedTestEvent, testEvent, testRecipient } from '@/lib/line/preview-reply-window';

import { claimLineWebhookEvent, releaseLineWebhookEvent } from '@/lib/line/webhook-dedupe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** 開箱報名等路徑含多段 DB；給足時間避免中途被殺 */
export const maxDuration = 30;

function eventReplyToken(event: LineWebhookEvent): string | undefined {
  return 'replyToken' in event && typeof event.replyToken === 'string'
    ? event.replyToken
    : undefined;
}

function processLineWebhookEvent(event: LineWebhookEvent, eventId: string | undefined): Promise<void> {
  return (async () => {
    try {
      const step = testEvent(event);
      if (!step || !('source' in event) || !event.source.userId) return;
      const uid = event.source.userId;
      const stamp = Number((event as {timestamp?: number}).timestamp);
      console.info('[test-bot] accepted', step, event.type, Date.now() - stamp);
      await inVerifiedTestEvent(event.replyToken, step, uid, async () => {
        runAfterReply(showLineLoadingAnimation(uid, 10));
        await handleLineWebhookEvent(event);
        console.info('[test-bot] completed', step, Date.now() - stamp);
      });
    } catch (e) {
      releaseLineWebhookEvent(eventId);
      console.error('[test-bot] event handler failed');
      await replyLineFallback(eventReplyToken(event));
    }
  })();
}

export async function POST(req: Request) {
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

  let payload: { events?: LineWebhookEvent[]; destination?: string };
  try {
    payload = JSON.parse(rawBody) as { events?: LineWebhookEvent[] };
  } catch {
    return NextResponse.json({ error: 'JSON 格式錯誤' }, { status: 400 });
  }

  const events = payload.events ?? [];
  if (!Array.isArray(events) || events.length > 1 || (events.length === 1 && !testEvent(events[0])) ||
      !(await testRecipient(payload.destination))) return NextResponse.json({ok:false}, {status:403});

  // LINE 只給 webhook 很短的回應時間。先確認簽章與事件格式、領取去重鎖，
  // 再立即回 200；回覆訊息與資料庫工作在同一個程序的背景 task 內完成。
  for (const event of events) {
    const eventId = 'webhookEventId' in event ? event.webhookEventId : undefined;
    if (!claimLineWebhookEvent(eventId)) {
      console.info('[line/webhook] duplicate event skipped', eventId);
      continue;
    }
    runAfterReply(processLineWebhookEvent(event, eventId));
  }

  return NextResponse.json({ ok: true });
}

export async function GET() {
  // 暖機：連一次 DB，減少下一則 webhook 冷啟動＋連線池開銷
  runAfterReply(
    (async () => {
      try {
        const { prisma } = await import('@/lib/prisma');
        await prisma.$queryRaw`SELECT 1`;
      } catch (err) {
        console.error('[line/webhook] warm db failed', err);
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
