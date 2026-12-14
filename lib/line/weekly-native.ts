import { weeklyPublicFeed } from './weekly-public';

type Feed = NonNullable<ReturnType<typeof weeklyPublicFeed>>;
type Item = Feed['products'][number];
type Flex = { type: 'flex'; altText: string; contents: Record<string, unknown> };

// Server only. Reload all five inputs together for each event, including confirmation.
// Never construct these from a postback or a previously rendered public feed.
export type WeeklySnapshot = Parameters<typeof weeklyPublicFeed> extends [...infer Inputs, number]
  ? Inputs : never;
export type WeeklyCartCheck = {
  variantId: string;
  quantityInCart: number;
  // null means no existing line. Never silently convert regular or stale units.
  existingLine: { revision: string; unitMinor: number } | null;
  sellableUnits: number; // after reservations and allocation across shared pools
  compatible: boolean;
  alreadyProcessed: boolean;
};
type Outcome =
  | { kind: 'reply'; message: Flex }
  | { kind: 'quote'; revision: string; productId: string; variantId: string;
      expiresAt: number; currency: 'TWD'; unitMinor: number; quantityAfter: number };

const ink = '#222019';
function action(label: string, data: string) {
  return { type: 'postback', label, data, displayText: label };
}
function box(contents: unknown[]) {
  return { type: 'box', layout: 'vertical', spacing: 'md', contents };
}
function line(text: string, size = 'sm', color = ink) {
  return { type: 'text', text, size, color, wrap: true };
}
function button(label: string, data: string, primary = false) {
  return {
    ...box([{ ...line(label, 'md'), weight: 'bold', align: 'center' }]),
    paddingAll: '14px', cornerRadius: '12px', backgroundColor: primary ? '#FFD54A' : '#F8F6EF',
    action: action(label, data),
  };
}
function navigation() {
  return [button('購物車', 'jd=shop_cart'), button('繼續逛街', 'jd=shop_browse')];
}
function reply(altText: string, contents: Record<string, unknown>): Outcome {
  return { kind: 'reply', message: { type: 'flex', altText, contents } };
}
function notice(text: string) {
  return reply(text, { type: 'bubble', body: box([line(text, 'md')]), footer: box(navigation()) });
}
function money(n: number) {
  return 'NT$' + Math.floor(n / 100) + (n % 100 ? '.' + String(n % 100).padStart(2, '0') : '');
}
function deadline(endsAt: number) {
  const end = new Date(endsAt + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
  return line('台灣時間 ' + end + ' 前有效', 'xs');
}
export const weeklyFlex = { action, box, button, line, money, deadline };

function bubble(feed: Feed, item: Item, mode: 'list' | 'detail' | 'confirm') {
  const keys = '&rev=' + feed.revision + '&product=' + item.productId + '&variant=' + item.variantId;
  const detail = 'jd=weekly_detail' + keys;
  const confirm = mode === 'confirm';
  return {
    type: 'bubble',
    hero: { type: 'image', url: item.imageUrl, size: 'full', aspectRatio: '1:1',
      aspectMode: 'fit', action: action('查看商品詳情', detail) },
    body: box([
      line(confirm ? '優惠已更新，請重新確認' : mode === 'detail' ? '本週優惠｜商品詳情' : '本週優惠'),
      { ...line(item.title, 'lg'), weight: 'bold' },
      ...(item.variantTitle ? [line('規格 ' + item.variantTitle)] : []),
      { ...line('原價 ' + money(item.priceMinor), 'sm', '#666666'), decoration: 'line-through' },
      { ...line('優惠價 ' + money(item.saleMinor), 'xl'), weight: 'bold' },
      deadline(feed.endsAt),
    ]),
    footer: box([
      button(confirm ? '確認新優惠並加入' : '加入購物車', 'jd=weekly_add' + keys, true),
      ...navigation(),
    ]),
  };
}

const entry = new Set(['本週優惠', 'jd=shop_weekly', 'jd=shop_category&category=weekly']);
const postback = /^jd=weekly_(detail|add)&rev=([a-f0-9]{64})&product=([1-9]\d{0,19})&variant=([1-9]\d{0,19})$/;
const legacy = /^jd=shop_(?:product|add)&variant=([1-9]\d{0,19})&category=weekly$/;

// Pure preview for the weekly route only. A quote never writes a cart or acknowledges
// an event. The eventual writer must check version, inventory and event ID atomically.
export function previewWeeklyLine(
  input: { type: 'text' | 'postback'; value: string },
  snapshot: WeeklySnapshot | null, now: number, cart?: WeeklyCartCheck,
): Outcome {
  const feed = snapshot ? weeklyPublicFeed(...snapshot, now) : null;
  if (!snapshot || !feed) return notice('目前沒有可用的本週優惠，歡迎繼續逛街。');
  if (input.type === 'text' ? input.value.trim() === '本週優惠' : entry.has(input.value)) {
    return reply('匠寵｜本週優惠', { type: 'carousel',
      contents: feed.products.map(p => bubble(feed, p, 'list')) });
  }
  const match = input.type === 'postback' && input.value.length <= 300 && postback.exec(input.value);
  const old = input.type === 'postback' && legacy.exec(input.value);
  const item = feed.products.find(p => match ? p.productId === match[3] && p.variantId === match[4]
    : old && p.variantId === old[1]);
  if (!item) return reply('這張優惠卡已失效', { type: 'bubble',
    body: box([line('這張優惠卡已失效，請重新選購。')]),
    footer: box([button('查看本週優惠', 'jd=shop_weekly', true), ...navigation()]) });
  if (!match || match[2] !== feed.revision) {
    return reply('優惠已更新，請重新確認', bubble(feed, item, 'confirm'));
  }
  if (match[1] === 'detail') return reply('本週優惠｜商品詳情', bubble(feed, item, 'detail'));

  if (!cart || cart.variantId !== item.variantId || cart.alreadyProcessed !== false ||
      !Number.isSafeInteger(cart.quantityInCart) || cart.quantityInCart < 0) {
    return notice('請先查看購物車，確認目前數量。');
  }
  if (cart.compatible !== true) return notice('優惠併用條件尚未確認，請先查看購物車。');
  const existing = cart.existingLine;
  if (cart.quantityInCart === 0 ? existing !== null :
      existing?.revision !== feed.revision || existing.unitMinor !== item.saleMinor) {
    return notice('購物車內已有不同價格或活動的商品，請先確認。');
  }
  const stock = snapshot[0].variants.find(v => v.legacyResourceId === item.variantId)?.inventoryQuantity ?? 0;
  const quantityAfter = cart.quantityInCart + 1;
  if (!Number.isSafeInteger(cart.sellableUnits) || quantityAfter > Math.min(stock, cart.sellableUnits)) {
    return notice('目前可售數量不足，請先查看購物車。');
  }
  return { kind: 'quote', productId: item.productId, variantId: item.variantId, revision: feed.revision,
    currency: feed.currency, unitMinor: item.saleMinor, quantityAfter, expiresAt: feed.endsAt };
}
