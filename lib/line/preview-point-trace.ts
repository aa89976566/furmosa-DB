import { createHash, randomUUID } from 'node:crypto';
import { WORLD_THEME } from './card-theme';
import { buildButtonMenuFlex, buildJarSuccessFlex, buildJarAlreadyCreditedFlex } from './flex-hubs';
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

// Preserve the two real receipt layouts. Only the private Preview issuer uses
// the postback form. The hidden reference is never proof of membership.
export const receiptSources = ['earned', 'repeat'] as const;
export type ReceiptSource = typeof receiptSources[number];
export type ReceiptTap = PointEvent & { receipt: ReceiptSource };
const receiptLabel = '查看我的點數';

// Normal receipts retain their content and balances. The Preview-only caller
// selects the tracked action. The button data is never displayed to customers.
export function trackedReceipt(card: LineReplyMessage, receipt: ReceiptSource, id = newPreviewPointCardId()) {
  if (card.type !== 'flex' || card.contents.type !== 'bubble' || !format.test(id)) return card;
  const footer = card.contents.footer as { contents: { action: Record<string,unknown> }[] } | undefined;
  const button = footer?.contents?.[0];
  if (!footer || footer.contents.length !== 1 || button?.action?.label !== receiptLabel ||
      button.action.type !== 'message' || button.action.text !== receiptLabel) return card;
  const action = { type: 'postback', label: receiptLabel, displayText: receiptLabel,
    data: tap + id + '&receipt=' + receipt };
  return { ...card, contents: { ...card.contents, footer: { ...footer,
    contents: [{ ...button, action }] } } };
}

export function readReceiptAction(data: unknown) {
  if (typeof data !== 'string') return null;
  for (const receipt of receiptSources) {
    const suffix = '&receipt=' + receipt;
    if (!data.endsWith(suffix)) continue;
    const id = readPreviewPointTap(data.slice(0, -suffix.length));
    if (id) return { id, receipt };
  }
  return null;
}

export function previewReceiptPair(balances: Parameters<typeof buildJarAlreadyCreditedFlex>[0]) {
  const ids = { earned: newPreviewPointCardId(), repeat: newPreviewPointCardId() };
  if (ids.earned === ids.repeat) throw new Error('Duplicate receipt reference');
  const messages = receiptSources.map(receipt => {
    const earned = receipt === 'earned';
    const card = earned ? buildJarSuccessFlex({ ...balances, pointsEarned: 1 })
      : buildJarAlreadyCreditedFlex(balances);
    if (card.type !== 'flex' || card.contents.type !== 'bubble') throw new Error('Invalid receipt bubble');
    const body = card.contents.body as { contents: { text: string }[] };
    const start = body.contents[1]?.text.indexOf('本店目前點數');
    if (start == null || start < 0) throw new Error('Receipt layout changed');
    card.altText = body.contents[0].text = earned ? '集點成功・示範（未加點）' : '已集過・示範（未加點）';
    body.contents[1].text = body.contents[1].text.slice(start);
    const result = trackedReceipt(card, receipt, ids[receipt]);
    if (result === card) throw new Error('Receipt button changed');
    return result;
  });
  return { ids, messages };
}

// Call only after verifying the signature. A delivery can contain unrelated
// events. Deduplicate valid requests with the issued card, not a delivery flag.
export function pointMessageEvents(
  events: readonly unknown[], now: number, begin: number, skip: (why: SkipReason) => void,
): PointEvent[] {
  return pointEvents(events, now, begin, skip, event => {
    const message = record(event.message);
    if (event.type !== 'message' || message.type !== 'text') return 'other';
    const id = readPreviewPointMessage(message.text);
    return id ? { id } : 'unmatched';
  });
}

export function receiptTapEvents(
  events: readonly unknown[], now: number, begin: number, skip: (why: SkipReason) => void,
): ReceiptTap[] {
  return pointEvents(events, now, begin, skip, event => {
    if (event.type !== 'postback') return 'other';
    return readReceiptAction(record(event.postback).data) ?? 'unmatched';
  });
}

function pointEvents<T extends { id: string }>(
  events: readonly unknown[], now: number, begin: number, skip: (why: SkipReason) => void,
  parse: (event: Record<string, unknown>) => T | 'other' | 'unmatched',
): (PointEvent & T)[] {
  const valid: (PointEvent & T)[] = [];
  for (const raw of events) {
    const event = record(raw);
    const source = record(event.source);
    const parsed = parse(event);
    if (typeof parsed === 'string') { skip(parsed); continue; }
    if (event.mode !== 'active') { skip('inactive'); continue; }
    if (source.type !== 'user' || typeof source.userId !== 'string' || !source.userId) {
      skip('source'); continue;
    }
    const { replyToken, webhookEventId, timestamp } = event;
    if (typeof replyToken !== 'string' || !replyToken ||
        typeof webhookEventId !== 'string' || !webhookEventId.trim()) { skip('missing'); continue; }
    if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) ||
        timestamp < begin || now - timestamp < -1000 || now - timestamp > 60000) {
      skip('expired'); continue;
    }
    valid.push({ ...parsed, userId:source.userId, timestamp, replyToken, webhookEventId });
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

// A signed envelope may contain both buttons. A slow or failed request must
// never prevent the other receipt from being processed, in either tap order.
export async function processReceiptTaps(
  taps: ReceiptTap[], handle: (tap: ReceiptTap) => Promise<unknown>,
  failed: (source: ReceiptSource) => void,
) {
  await Promise.all(taps.map(async event => {
    try { await handle(event); }
    catch { failed(event.receipt); }
  }));
}

// Separate the row key (unique per source in this run) from the private
// binding. A different bot, member or stale card cannot claim this row.
export function receiptRow(run: string, receipt: ReceiptSource) {
  return { id: 'preview_point_' + run + '_' + receipt, entityType: 'preview_points_tap' };
}
export function receiptClaim(run: string, receipt: ReceiptSource, id: string, bot: string, uid: string) {
  if (!format.test(id) || !bot || !uid || !run) throw new Error('Invalid receipt binding');
  const entityId = createHash('sha256').update(JSON.stringify([run, receipt, id, bot, uid])).digest('hex');
  return { ...receiptRow(run, receipt), entityId };
}
