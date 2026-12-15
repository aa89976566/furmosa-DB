import { editPurchaseSource, purchaseSource } from '../products/purchase-source';
import { isMadeToOrderHqProduct } from './shipment-advisory';
import { parsePurchaseRule, readPurchaseRule, withPurchaseRule } from './purchase-rule';
import { supplyHint, supplyLinks, supplyMode, supplyNotes } from './supply';

export function supplySettings(product: {
  id: string; sku: string; updatedAt: Date; notes: string | null;
  vendor: { name: string; notes: string | null; status: string } | null;
}) {
  const vendor = product.vendor?.status === 'active' ? product.vendor : null;
  return {
    id: product.id, version: product.updatedAt.toISOString(),
    mode: supplyMode(product.sku, product.notes), fixed: isMadeToOrderHqProduct(product.sku),
    hint: supplyHint(product.notes), rule: readPurchaseRule(product.notes),
    links: supplyLinks(product.notes, vendor?.notes, vendor?.name),
  };
}
export type SupplySettings = ReturnType<typeof supplySettings>;

export function applySupplySettings(sku: string, original: string | null, form: FormData) {
  function field(key: string) {
    const value = form.get(key);
    if (typeof value !== 'string' || form.getAll(key).length !== 1) throw new Error('請確認叫貨與進貨設定');
    return value;
  }
  if (field('purchaseFields') !== '1') throw new Error('請重新載入進貨設定');
  const unit = field('purchaseUnit');
  for (const key of ['purchaseContentUnit', 'purchaseContentQuantity', 'purchasePackGrams', 'purchaseMinimum', 'purchaseStep']) {
    if (form.has(key)) field(key);
  }
  const prior = readPurchaseRule(original);
  if (prior?.contents && prior.unit === unit && !form.has('purchaseContentUnit')) {
    throw new Error('請重新載入商品，核對進貨換算單位');
  }
  const rule = parsePurchaseRule(form);
  const updated = supplyNotes(sku, original, field('mode'), field('link'), field('hint'), field('channel'));
  return withPurchaseRule(updated, rule);
}

// Regular product edits never own these fields. Preserve the current server values.
const reserved = /^[ \t]*\[HQ(?:進貨|供貨|叫貨|訂貨提醒)\]/;
const protectedLine = (line: string) => reserved.test(line) || Boolean(purchaseSource(line).url);
export function visibleProductNotes(notes?: string | null) {
  return (notes ?? '').split(/\r?\n/).filter(line => !protectedLine(line)).join('\n');
}
export function preserveSupplySettings(original: string | null, input: string | null, url?: FormDataEntryValue | null) {
  if ((input ?? '').split(/\r?\n/).some(line => reserved.test(line))) throw new Error('請使用「進貨設定」修改叫貨資料');
  const source = typeof url === 'string' && url.trim() !== (purchaseSource(original).url ?? '')
    ? editPurchaseSource(original, url) : original;
  const fields = (source ?? '').split(/\r?\n/).filter(protectedLine);
  return [...fields, input].filter(Boolean).join('\n') || null;
}
