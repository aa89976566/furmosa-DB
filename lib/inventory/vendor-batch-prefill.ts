import type { Prisma } from '@prisma/client';
import { supplyMode } from './supply';
import { inventoryUnit } from './workbench';
import { batchMeasure, vendorQuantityIssue, type VendorBatch } from './vendor-batches';

// An order for a parent SKU does not identify a variant, bundle component or shared source.
export const batchStockSelection = {
  inventorySourceProductId: true,
  priceTiers: {
    where: { OR: [
      { inventoryPolicy: 'variant' }, { inventorySourceTierId: { not: null } }, { bundleComponents: { some: {} } },
    ] },
    select: { id: true }, take: 1,
  },
} satisfies Prisma.ProductSelect;

type BatchProduct = {
  inventorySourceProductId?: string | null; priceTiers?: { id: string }[];
  id: string; sku: string; unit: string; notes: string | null; vendorId: string | null;
  status?: string; productCategory?: string;
};
type Prefill = { items: { productId: string; quantity: number }[] } | { error: string };

// Quantities here represent the whole order. Deliveries are tracked independently.
export function vendorBatchPrefill(batch: VendorBatch, products: readonly BatchProduct[]): Prefill {
  if (batch.direct) return { error: '廠商直寄不建立主倉採購單。' };
  if (!batch.vendorId || !batch.number.trim() || !batch.items.length) return { error: '請先核對叫貨批號、廠商及商品。' };
  const lookup = new Map(products.map(product => [product.id, product]));
  const seen = new Set<string>();
  const items = [];
  for (const line of batch.items) {
    const product = lookup.get(line.productId);
    if (!product || product.vendorId !== batch.vendorId || (product.status && product.status !== 'active')
      || (product.productCategory && product.productCategory !== 'STANDARD')) {
      return { error: line.name + ' 已停用、未上架或已變更供應商，請先核對。' };
    }
    if (product.inventorySourceProductId || product.priceTiers?.length) {
      return { error: line.name + ' 涉及共用庫存、規格或組合品，請先核對實際入庫品項。' };
    }
    if (seen.has(product.id)) return { error: line.name + ' 在同一批重複，請先核對。' };
    seen.add(product.id);
    const mode = supplyMode(product.sku, product.notes);
    if (mode !== 'stock' && mode !== 'order') return { error: line.name + ' 目前不適用主倉採購。' };
    if (!product.unit || inventoryUnit(product.unit) !== product.unit) {
      return { error: line.name + ' 的庫存單位尚未確認，請先核對商品。' };
    }
    const { rule } = line;
    if (rule && (rule.unit !== line.unit || (rule.contents && rule.packGrams !== null)
      || vendorQuantityIssue(rule, line.quantity))) return { error: line.name + ' 的叫貨規格與數量不一致。' };
    // Never use current packaging, the sales tier, or a guessed one-to-one conversion.
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) return { error: line.name + ' 的叫貨數量不正確。' };
    let measure;
    try {
      measure = batchMeasure(line);
    } catch {
      return { error: line.name + ' 的換算數量超出範圍，請先核對。' };
    }
    if (measure.unit !== product.unit) {
      return { error: line.name + ' 缺少叫貨當時由「' + line.unit + '」換為「' + product.unit + '」的規格。' };
    }
    const { quantity } = measure;
    items.push({ productId: product.id, quantity });
  }
  return { items };
}
