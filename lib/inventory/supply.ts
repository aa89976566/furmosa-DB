import { isMadeToOrderHqProduct } from './shipment-advisory';
import { purchaseSource, purchaseSourceLinkLine } from '../products/purchase-source';

export const modeLabel = {
  stock: '主倉現貨',
  order: '接單採購',
  direct: '廠商直寄',
  make: '接單製作',
  unknown: '待確認',
} as const;
export type SupplyMode = keyof typeof modeLabel;
export const modes = Object.keys(modeLabel) as SupplyMode[];
export const instructions: Record<SupplyMode, string> = {
  stock: '先查主倉盤點量，再核對待出貨與在途數量。',
  order: '接單後向貨源訂購，送到匠寵，點收後再出貨。',
  direct: '先確認廠商有貨，再請廠商直寄客人。免做主倉入庫。',
  make: '依需求安排製作，確認規格及原料。',
  unknown: '先確認誰備貨、誰寄出，避免重複訂購。',
};

export function isNonStock(mode: SupplyMode) {
  return mode === 'order' || mode === 'direct' || mode === 'make';
}

const modeLine = /^\[HQ供貨\] (stock|order|direct|make)$/;
const hintLine = /^\[HQ訂貨提醒\] (.+)$/;
export function supplyMode(sku: string, notes?: string | null): SupplyMode {
  if (isMadeToOrderHqProduct(sku)) return 'make';
  const lines = (notes ?? '').split(/\r?\n/).filter(line => line.startsWith('[HQ供貨]'));
  return lines.length === 1 ? (lines[0].match(modeLine)?.[1] as SupplyMode | undefined) ?? 'unknown' : 'unknown';
}

export function supplyHint(notes?: string | null) {
  return (notes ?? '').split(/\r?\n/).find(line => hintLine.test(line))?.match(hintLine)?.[1]?.slice(0, 120) ?? '';
}

// A channel is independent from physical stock and shipping responsibility.
const confirmedLineVendors = new Set(['qiqi', 'qiqi天然寵食', '寵物村', 'nibo']);
const channelLine = /^\[HQ叫貨\] (line|web)$/;
const recordedLine = /^[ \t]*(?:貨源|採購方式|叫貨方式|訂貨方式|採購管道|叫貨管道)[：:][ \t]*LINE(?:$|[（( \t]|叫貨|訂購|下單)/im;
export type SupplyChannel = 'auto' | 'line' | 'web';

export function supplyLinks(notes?: string | null, vendorNotes?: string | null, vendorName?: string | null) {
  const product = purchaseSource(notes);
  const vendor = purchaseSource(vendorNotes);
  const name = vendorName?.trim() ?? '';
  const channel = ((notes ?? '').split(/\r?\n/).find(l => channelLine.test(l))?.match(channelLine)?.[1] ?? 'auto') as SupplyChannel;
  // A product may have both a reference page and its own LINE contact.
  const sources = (notes ?? '').split(/\r?\n/).map(line => purchaseSource(line));
  const direct = sources.find(link => link.url && !link.isLine)?.url ?? null;
  const productLine = sources.find(link => link.url && link.isLine)?.url;
  const contact = productLine ?? vendor.url;
  const contactIsLine = Boolean(productLine || (contact && vendor.isLine));
  const byLine = channel === 'line' || (channel !== 'web' && (
    Boolean(productLine) || product.isLine || recordedLine.test(notes ?? '') || confirmedLineVendors.has(name.toLowerCase())
      || (!direct && (vendor.isLine || recordedLine.test(vendorNotes ?? '')))
  ));
  const lineReady = byLine && Boolean(name || contactIsLine);
  return {
    direct, contact, contactIsLine, line: Boolean(productLine || product.isLine), channel, byLine, lineReady,
    missing: byLine ? !lineReady : channel === 'web' ? !direct : !direct && !contact,
  };
}

export function supplyNotes(sku: string, original: string | null, mode: string, url: string, hint: string, channel?: string) {
  if (channel !== undefined && !['auto', 'line', 'web'].includes(channel)) throw new Error('請確認叫貨管道');
  if (!modes.some(value => mode === value)) throw new Error('請選擇供貨方式');
  if (isMadeToOrderHqProduct(sku) && mode !== 'make') throw new Error('已有現做規則，請維持接單製作');
  const memo = hint.trim();
  if (memo.length > 120 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(memo)) throw new Error('提醒限一行，最多 120 字');
  const parts = (original ?? '').split(/\r?\n/).filter(line => !modeLine.test(line) && !hintLine.test(line) && (channel === undefined || !channelLine.test(line)));
  if (parts.some(line => line.startsWith('[HQ供貨]'))) throw new Error('原有供貨設定需先核對');
  if (channel !== undefined && parts.some(line => line.startsWith('[HQ叫貨]'))) throw new Error('原有叫貨管道需先核對');
  let body = parts.join('\n');
  const link = url.trim();
  if (link) {
    if (!/^https?:\/\//i.test(link) || /[\s｜|<>"'\\\u0000-\u001f]/.test(link) || link.length > 2048) throw new Error('請貼上完整訂購網址或 LINE 連結');
    const source = purchaseSource('貨源連結：' + link);
    if (!source.url) throw new Error('請確認貨源網址，不可包含帳號密碼');
    if (channel !== undefined) {
      // Editing one kind of link must never erase the other or the original notes.
      const index = parts.findIndex(line => {
        const prior = purchaseSource(line);
        return prior.url && prior.isLine === source.isLine;
      });
      if (index < 0) parts.unshift('貨源連結：' + source.url);
      else if (purchaseSource(parts[index]).url !== source.url) {
        const previous = parts[index].match(purchaseSourceLinkLine)![1];
        parts[index] = parts[index].replace(previous, () => source.url!);
      }
      body = parts.join('\n').trim();
    } else if (source.url !== purchaseSource(original).url) {
      body = ['貨源連結：' + source.url, body.replace(purchaseSourceLinkLine, '').trim()].filter(Boolean).join('\n');
    }
  }
  if (channel === 'web' && !supplyLinks(body).direct) throw new Error('網頁訂購需填商品訂購網址，不能只填 LINE');
  return [channel && channel !== 'auto' ? '[HQ叫貨] ' + channel : '', mode === 'unknown' ? '' : '[HQ供貨] ' + mode, memo ? '[HQ訂貨提醒] ' + memo : '', body].filter(Boolean).join('\n');
}

export function stockGapGrams(onHand: number, reserved: number, incoming: number, verified: boolean) {
  if (!verified || ![onHand, reserved, incoming].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return Math.max(0, reserved - onHand - incoming);
}
