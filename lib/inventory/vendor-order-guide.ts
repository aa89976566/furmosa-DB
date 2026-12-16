import { readPurchaseRule, type PurchaseRule } from './purchase-rule';
import { supplyLinks, supplyMode, type SupplyMode } from './supply';
import { needsReview } from './vendor-terms';
import { readVendorSheets } from './vendor-sheets';
import type { SupplySettings } from './supply-settings';

type Vendor = { name: string; notes: string | null };
type Item = { sku: string; notes: string | null };
type Channel = 'line' | 'web' | 'sheet' | 'contact' | 'unknown';
export type OrderChannel = { kind: Channel; url: string | null };
export type OrderSetup = { mode: SupplyMode; rule: PurchaseRule | null; channel: OrderChannel };

export type VendorSummary = {
  ready: number; incomplete: number; missing: number; make: number; line: boolean; web: boolean;
  order: boolean; dispatch: boolean; needsSource: boolean;
};

function resolveChannel(links: SupplySettings['links'], orderSheet: string | null): OrderChannel {
  if (links.lineReady) return { kind: 'line', url: links.contactIsLine ? links.contact : null };
  if (links.direct && !links.byLine) return { kind: 'web', url: links.direct };
  // Only the order form can be a fallback. A dispatch sheet cannot place an order.
  if (links.channel === 'auto' && orderSheet) return { kind: 'sheet', url: orderSheet };
  if (links.channel === 'auto' && links.contact) return { kind: 'contact', url: links.contact };
  return { kind: 'unknown', url: null };
}

// Use the server-confirmed edit if the route refresh still carries the old version.
// The terms list, counts, channel and batch composer must all agree on this version.
export function currentOrderProduct<T extends SupplySettings & { channel: OrderChannel }>(
  row: T, saved: SupplySettings | undefined, orderSheet: string | null,
): T {
  if (!saved || saved.id !== row.id || saved.version <= row.version) return row;
  return { ...row, ...saved, channel: resolveChannel(saved.links, orderSheet) };
}

export function vendorGuide(vendor: Vendor) {
  const sheets = readVendorSheets(vendor.notes);
  const channel = (notes: string | null) => resolveChannel(supplyLinks(notes, vendor.notes, vendor.name), sheets.order);
  function setup(p: Item): OrderSetup {
    const mode = supplyMode(p.sku, p.notes);
    return { mode, rule: readPurchaseRule(p.notes), channel: channel(p.notes) };
  }
  function summary(products: Item[]): VendorSummary {
    const settings = products.map(setup).filter(p => p.mode !== 'make');
    const eligible = settings.filter(canRegister);
    const ready = eligible.length;
    const methods = new Set(settings.map(p => p.channel.kind));
    if (!products.length) methods.add(channel(null).kind);
    return {
      ready, incomplete: eligible.filter(needsReview).length, missing: settings.length - ready, make: products.length - settings.length,
      line: methods.has('line'), web: methods.has('web'), order: Boolean(sheets.order), dispatch: Boolean(sheets.dispatch),
      needsSource: methods.has('unknown') || methods.has('contact'),
    };
  }
  return { sheets, setup, summary };
}

// Recording an existing order is possible even if a link to the original source is missing.
export function canRegister<T extends Pick<OrderSetup, 'rule' | 'mode'>>(p: T): p is T & { rule: PurchaseRule } {
  return Boolean(p.rule) && ['stock', 'order', 'direct'].includes(p.mode);
}

export function missingSetup(p: Pick<OrderSetup, 'mode' | 'rule'>) {
  if (p.mode === 'make') return '';
  return [p.mode === 'unknown' && '供貨方式', !p.rule && '進貨規格'].filter(Boolean).join('、');
}

export function orderAdvice(channels: OrderChannel[]) {
  if (!channels.length) return '';
  const methods = new Set(channels.map(c => c.kind));
  const windows = new Set(channels.filter(c => c.kind === 'line').map(c => c.url));
  if (methods.size > 1 || windows.size > 1) return '品項有不同叫貨管道或聯絡窗口，請分開核對，避免整批重複下單。';
  switch (channels[0].kind) {
    case 'line': return '請貼到廠商 LINE，確認品項與數量後送出。';
    case 'web': return '請開啟各商品訂購頁，核對規格後下單。';
    case 'sheet': return '請開啟上方訂貨表，依表格欄位填寫並確認。';
    default: return '叫貨管道待確認，請先向廠商核對。';
  }
}
