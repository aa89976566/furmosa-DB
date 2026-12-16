import { NextResponse } from 'next/server';
import {
  getLineChannelSecret,
  getLineWebhookEnvChecks,
  isLineWebhookConfigured,
} from '@/lib/line/config';
import { runAfterReply } from '@/lib/line/defer';
import { handleLineWebhookEvent, type LineWebhookEvent } from '@/lib/line/handle-event';
import { showLineLoadingAnimation } from '@/lib/line/loading';
import { isMenuTabNavigation } from '@/lib/line/menu-tabs';
import { replyLineFallback } from '@/lib/line/reply';
import { verifyLineSignature } from '@/lib/line/verify-signature';
import { claimLineWebhookEvent, releaseLineWebhookEvent } from '@/lib/line/webhook-dedupe';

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
  if (event.type === 'postback' && 'postback' in event) {
    return !isMenuTabNavigation(new URLSearchParams(event.postback?.data).get('jd'));
  }
  if (event.type !== 'message') return false;
  if (!('message' in event) || event.message?.type !== 'text') return true;
  return !FAST_SHOP_ACTION_RE.test(event.message.text?.trim() ?? '');
}

function processLineWebhookEvent(event: LineWebhookEvent, eventId: string | undefined): Promise<void> {
  return (async () => {
    try {
      await handleLineWebhookEvent(event);
    } catch (e) {
      releaseLineWebhookEvent(eventId);
      console.error('[line/webhook] event error', e);
      const action = event.type === 'postback' && 'postback' in event
        ? new URLSearchParams(event.postback?.data).get('jd') : null;
      const fallback = action === 'cp_groom_ok'
        ? '小編暫時無法確認兌換結果，請先查看「我的優惠券」。若點數有扣、券卻沒出現，請直接留言，先別重複兌換喔。'
        : action === 'cp_gift_ok'
          ? '小編暫時無法確認贈品兌換結果，請先別再換一次。直接留言，我們會幫你查詢。'
          : undefined;
      await replyLineFallback(eventReplyToken(event), fallback);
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

  let payload: { events?: LineWebhookEvent[] };
  try {
    payload = JSON.parse(rawBody) as { events?: LineWebhookEvent[] };
  } catch {
    return NextResponse.json({ error: 'JSON 格式錯誤' }, { status: 400 });
  }

  const events = payload.events ?? [];

  // 感知速度：先顯示 Loading，再做業務（不 await）
  for (const event of events) {
    if (!shouldShowLoading(event)) continue;
    const uid = eventUserId(event);
    if (uid) void showLineLoadingAnimation(uid, 20);
  }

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
