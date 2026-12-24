import { createHash } from 'node:crypto';
import { readVendorSheets } from '../inventory/vendor-sheets';
import { supplyLinks, type SupplyMode } from '../inventory/supply';
import { describePurchaseRule, readPurchaseRule } from '../inventory/purchase-rule';

export function purchaseAccess(role?: string | null) {
  if (role === 'admin') return 'manager';
  if (role === 'warehouse' || role === 'inventory_reviewer') return 'operator';
  return null;
}

export const labels = {
  check: '待確認', needed: '待採購', bought: '已採購', received: '已到貨', skip: '免採購',
  notified: '已通知廠商', dispatched: '廠商已寄出',
  making: '製作中', made: '已完成製作',
};
export type Stage = keyof typeof labels;
type Flow = Partial<Record<Stage, Stage[]>>;
const purchase: Flow = {
  check: ['needed', 'skip'], needed: ['bought', 'skip'],
  bought: ['received', 'needed'], received: ['bought'], skip: ['check'],
};
const flows: Record<SupplyMode, Flow> = {
  unknown: purchase,
  order: purchase,
  stock: { ...purchase, check: ['skip', 'needed'] },
  direct: { check: ['notified'], notified: ['dispatched', 'check'], dispatched: ['notified'] },
  make: { check: ['making'], making: ['made', 'check'], made: ['making'] },
};

/** When the product's mode changed, keep the old log visible until explicitly reset. */
export function progress(mode: SupplyMode, state: Stage) {
  const allowed = flows[mode][state];
  const closed = Boolean(allowed && ['received', 'skip', 'dispatched', 'made'].includes(state));
  const actions = (allowed ?? ['check' as const]).map(value => {
    const undo = !allowed || closed || value === 'check' || (state === 'bought' && value === 'needed');
    return { value, label: (undo ? '退回' : '標記') + labels[value] };
  });
  const canInquire = Boolean(allowed && mode !== 'make' && (state === 'check' || state === 'needed'));
  return { label: labels[state], actions, closed, changed: !allowed, canInquire };
}

export function stage(value?: string | null): Stage {
  return value && Object.hasOwn(labels, value) ? value as Stage : 'check';
}

export function lineKey(item: { id: string; productId: string; variantKey: string | null; quantity: number }) {
  return createHash('sha256').update(JSON.stringify([item.id, item.productId, item.variantKey, item.quantity])).digest('hex');
}

export function purchaseInfo(product: {
  notes: string | null; vendor: { id?: string; name: string; notes: string | null; status: string } | null;
  priceTiers: { id: string; cost?: number | null; status: string; variantName: string | null;
    unitQty: number; unit: string; weightGrams: number | null; shopifySku: string | null }[];
}, variantKey: string | null) {
  const vendor = product.vendor?.status === 'active' ? product.vendor : null;
  const sheets = readVendorSheets(vendor?.notes);
  const links = supplyLinks(product.notes, vendor?.notes, vendor?.name);
  const tier = product.priceTiers.find(t => t.id === variantKey && t.status === 'active');
  const rule = readPurchaseRule(product.notes);
  return {
    vendorId: vendor?.id, sheets,
    vendor: vendor?.name || '供應商待確認',
    purchaseSpec: rule ? describePurchaseRule(rule) : null,
    invalidRule: !rule && /^[ \t]*\[HQ進貨\]/m.test(product.notes ?? ''),
    url: links.direct,
    contact: links.contact === links.direct ? null : links.contact,
    isLine: links.contactIsLine || (!links.contact && links.byLine),
    missingSource: !links.direct && !links.lineReady && !sheets.order,
    byLine: links.byLine,
    lineReady: links.lineReady,
    cost: tier?.cost && tier.cost > 0 ? tier.cost : null,
    spec: tier ? [tier.variantName, tier.shopifySku,
      tier.weightGrams ? tier.weightGrams + ' g' : tier.unitQty + tier.unit].filter(Boolean).join(' · ') : '規格待核對',
  };
}

// Build the clipboard text on the server from product fields only.
export function purchaseInquiry(mode: SupplyMode,
  item: { productName: string; quantity: number; unit?: string | null },
  info: Pick<ReturnType<typeof purchaseInfo>, 'byLine' | 'lineReady' | 'spec' | 'purchaseSpec' | 'invalidRule'>,
) {
  if (mode === 'make' || !info.byLine || !info.lineReady || info.invalidRule) return null;
  if (!item.productName.trim() || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) return null;
  // The sales tier and quantity may be repacked from a very different supplier lot.
  if (info.purchaseSpec) return [
    '您好，想先詢問「' + item.productName.trim() + '」的供貨條件，這次僅詢貨。',
    '我們記錄的進貨規格為「' + info.purchaseSpec + '」。',
    '麻煩確認目前的包裝規格、最低訂購量和最快出貨日，謝謝！',
  ].join('\n');
  return [
    '您好，想詢問以下商品：',
    '品名：' + item.productName.trim(),
    info.spec === '規格待核對' ? '規格待核對，請協助確認。' : '規格：' + info.spec,
    // Shopify counts variants, not the grams or pieces in a single pack.
    '數量：' + item.quantity + ' 份（按上述規格）',
    '請問目前有貨嗎？最快何時可以出貨？謝謝！',
  ].join('\n');
}

export function nextStage(previous: { id: string; newStatus: string } | undefined | null, revision: string, next: unknown, mode: SupplyMode = 'unknown') {
  if ((previous?.id ?? '') !== revision) return undefined;
  return progress(mode, stage(previous?.newStatus)).actions.find(action => action.value === next)?.value;
}
