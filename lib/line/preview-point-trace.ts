import { randomUUID } from 'node:crypto';
import { WORLD_THEME } from './card-theme';
import { buildButtonMenuFlex } from './flex-hubs';
import type { LineReplyMessage } from './reply';

// This reference identifies a test card only. It never authenticates the user.
// The Preview-only caller verifies the signed sender, channel, run and membership.
const format = /^[0-9A-F]{8}$/;
const tap = 'jd=cp_points&previewCard=';
export function newPreviewPointCardId() {
  return randomUUID().slice(0, 8).toUpperCase();
}
export function readPreviewPointTap(data: unknown): string | null {
  if (typeof data !== 'string' || !data.startsWith(tap)) return null;
  const id = data.slice(tap.length);
  return format.test(id) ? id : null;
}
const messagePrefix = '查看我的點數 · P-';
export function readPreviewPointMessage(text: unknown) {
  if (typeof text !== 'string' || !text.startsWith(messagePrefix)) return null;
  const id = text.slice(messagePrefix.length);
  return format.test(id) ? id : null;
}

type PointEvent = {
  id: string; userId: string; timestamp: number; replyToken: string; webhookEventId: string;
};
type SkipReason = 'other' | 'unmatched' | 'expired' | 'source' | 'inactive' | 'missing';
const record = (input: unknown): Record<string,unknown> =>
  input !== null && typeof input === 'object' ? input as Record<string,unknown> : {};

// Call only after verifying the signature. A delivery can contain unrelated
// events. Deduplicate valid requests with the issued card, not a delivery flag.
export function pointMessageEvents(
  events: readonly unknown[], now: number, begin: number, skip: (why: SkipReason) => void,
): PointEvent[] {
  const valid: PointEvent[] = [];
  for (const raw of events) {
    const event = record(raw);
    const message = record(event.message);
    const source = record(event.source);
    if (event.type !== 'message' || message.type !== 'text') { skip('other'); continue; }
    const id = readPreviewPointMessage(message.text);
    if (!id) { skip('unmatched'); continue; }
    if (event.mode !== 'active') { skip('inactive'); continue; }
    if (source.type !== 'user' || typeof source.userId !== 'string' || !source.userId) {
      skip('source'); continue;
    }
    const { replyToken, webhookEventId, timestamp } = event;
    if (typeof replyToken !== 'string' || !replyToken ||
        typeof webhookEventId !== 'string' || !webhookEventId) { skip('missing'); continue; }
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) ||
        timestamp < begin || now - timestamp < -1000 || now - timestamp > 60000) {
      skip('expired'); continue;
    }
    valid.push({ id, userId:source.userId, timestamp, replyToken, webhookEventId });
  }
  return valid;
}

export function buildPreviewPointButton(id: string) {
  if (!format.test(id)) throw new Error('Invalid test card reference');
  const label = '查看我的點數';
  return buildButtonMenuFlex({
    theme: WORLD_THEME.jar, title: '我的換罐點數',
    altText: '點數測試卡 P-' + id,
    subtitle: '好好寵物美容\n測試卡 P-' + id + ' · 限用一次',
    items: [{ label, style: 'primary', height: 'md',
      action: { type: 'message', text: messagePrefix + id } }],
  });
}

// Preserve the normal points body. Never offer coupon/history actions in the test.
export function previewPointResult(id: string, messages: LineReplyMessage[]): LineReplyMessage {
  const card = messages[0];
  if (!format.test(id) || messages.length !== 1 || card?.type !== 'flex' ||
      card.altText !== '點數折價券' || card.contents.type !== 'bubble') {
    throw new Error('Unexpected points result');
  }
  const body = card.contents.body as { contents: unknown[] } | undefined;
  const styles = card.contents.styles as { body?: unknown } | undefined;
  if (!Array.isArray(body?.contents) || !styles?.body) throw new Error('Missing points body');
  return {
    type: 'flex', altText: card.altText + ' · P-' + id,
    contents: { type: 'bubble', size: card.contents.size, styles: { body: styles.body },
      body: { ...body, contents: [...body.contents, {
        type: 'text', text: '測試卡 P-' + id, size: 'xs',
        color: WORLD_THEME.jar.muted, margin: 'md', wrap: true,
      }] },
    },
  };
}

// Reserve once per Preview run, even across instances. A new webhook event ID
// for an extra tap cannot trigger a second reply to this card.
export async function takePreviewPointCard(
  id: string, claim: (cardId: string) => Promise<{ count: number }>,
) {
  return format.test(id) && (await claim(id)).count === 1;
}
