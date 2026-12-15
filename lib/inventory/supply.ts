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

// The product link and the vendor's general contact are independent.
export function supplyLinks(notes?: string | null, vendorNotes?: string | null) {
  const product = purchaseSource(notes);
  const vendor = purchaseSource(vendorNotes);
  return {
    direct: product.isLine ? null : product.url,
    line: product.isLine,
    contact: product.isLine && product.url ? product.url : vendor.url,
    contactIsLine: product.isLine && product.url ? true : vendor.isLine,
  };
}

export function supplyNotes(sku: string, original: string | null, mode: string, url: string, hint: string) {
  if (!modes.some(value => mode === value)) throw new Error('請選擇供貨方式');
  if (isMadeToOrderHqProduct(sku) && mode !== 'make') throw new Error('已有現做規則，請維持接單製作');
  const memo = hint.trim();
  if (memo.length > 120 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(memo)) throw new Error('提醒限一行，最多 120 字');
  const parts = (original ?? '').split(/\r?\n/).filter(line => !modeLine.test(line) && !hintLine.test(line));
  if (parts.some(line => line.startsWith('[HQ供貨]'))) throw new Error('原有供貨設定需先核對');
  let body = parts.join('\n');
  const link = url.trim();
  if (link) {
    if (!/^https?:\/\//i.test(link) || /[\s｜|<>"'\\\u0000-\u001f]/.test(link) || link.length > 2048) throw new Error('請貼上完整訂購網址或 LINE 連結');
    const source = purchaseSource('貨源連結：' + link);
    if (!source.url) throw new Error('請確認貨源網址，不可包含帳號密碼');
    if (source.url !== purchaseSource(original).url) {
      body = ['貨源連結：' + source.url, body.replace(purchaseSourceLinkLine, '').trim()].filter(Boolean).join('\n');
    }
  }
  return [mode === 'unknown' ? '' : '[HQ供貨] ' + mode, memo ? '[HQ訂貨提醒] ' + memo : '', body].filter(Boolean).join('\n');
}

export function stockGapGrams(onHand: number, reserved: number, incoming: number, verified: boolean) {
  if (!verified || ![onHand, reserved, incoming].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return Math.max(0, reserved - onHand - incoming);
}
