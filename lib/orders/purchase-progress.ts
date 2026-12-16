import { createHash } from 'node:crypto';
import { purchaseSource } from '../products/purchase-source';

export const labels = {
  check: '待確認', needed: '待採購', bought: '已採購', received: '已到貨', skip: '免採購',
};
export type Stage = keyof typeof labels;
export const moves: Record<Stage, Stage[]> = {
  check: ['needed', 'skip'], needed: ['bought', 'skip'],
  bought: ['received', 'needed'], received: ['bought'], skip: ['check'],
};

export function stage(value?: string | null): Stage {
  return value && Object.hasOwn(labels, value) ? value as Stage : 'check';
}

export function lineKey(item: { id: string; productId: string; variantKey: string | null; quantity: number }) {
  return createHash('sha256').update(JSON.stringify([item.id, item.productId, item.variantKey, item.quantity])).digest('hex');
}

export function purchaseInfo(product: {
  notes: string | null; vendor: { name: string; notes: string | null; status: string } | null;
  priceTiers: { id: string; cost: number | null; status: string; variantName: string | null;
    unitQty: number; unit: string; weightGrams: number | null; shopifySku: string | null }[];
}, variantKey: string | null) {
  const vendor = product.vendor?.status === 'active' ? product.vendor : null;
  const direct = purchaseSource(product.notes);
  const channel = purchaseSource(vendor?.notes);
  const isLine = direct.isLine || (!direct.url && channel.isLine);
  const tier = product.priceTiers.find(t => t.id === variantKey && t.status === 'active');
  return {
    vendor: vendor?.name || '供應商待確認',
    url: direct.url,
    contact: direct.url || (direct.isLine && !channel.isLine) ? null : channel.url,
    isLine,
    missingSource: !direct.url && !isLine,
    cost: tier?.cost && tier.cost > 0 ? tier.cost : null,
    spec: tier ? [tier.variantName, tier.shopifySku,
      tier.weightGrams ? tier.weightGrams + ' g' : tier.unitQty + tier.unit].filter(Boolean).join(' · ') : '規格待核對',
  };
}

export function nextStage(previous: { id: string; newStatus: string } | undefined | null, revision: string, next: unknown) {
  if ((previous?.id ?? '') !== revision) return undefined;
  return moves[stage(previous?.newStatus)].find(s => s === next);
}
