import { purchaseGapUnit, type PurchaseRule } from './purchase-rule';

export type VendorBatch = {
  id: string;
  revision: string;
  vendorId: string;
  number: string;
  direct: boolean;
  created: string;
  orderUrl: string | null;
  dispatchUrl: string | null;
  items: Array<{
    productId: string;
    name: string;
    // Older batches have no SKU snapshot and can still be checked by their original names.
    sku?: string;
    sourceSku?: string | null;
    unit: string;
    quantity: number;
    rule?: PurchaseRule;
    shipped: number;
    received: number;
  }>;
  events: Array<{
    date: string;
    document: string;
    url: string | null;
    lines: Array<{ productId: string; shipped: number; received: number }>;
  }>;
};

export type BatchResult = { batch: VendorBatch } | { error: string };
export class VendorBatchError extends Error {}

const validAmount = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;

// Operators enter supplier units (e.g. cases), never inferred sales units or order counts.
export function vendorQuantityIssue(rule: PurchaseRule, quantity: number): string | null {
  const { minimum, step } = rule;
  if (!validAmount(quantity) || quantity === 0) return '叫貨量須為正整數';
  if (!validAmount(quantity * (rule.packGrams ?? rule.contents?.quantity ?? 1))) return '換算後超出數量範圍';
  const unit = rule.unit === 'g' ? '克' : rule.unit;
  if (minimum && quantity < minimum) return '最低叫貨量為 ' + minimum + ' ' + unit;
  if (minimum && !step && quantity > minimum) return '超過最低量，請先設定每次加訂量';
  if (step && (quantity - (minimum ?? 0)) % step !== 0) return '請按每次加訂 ' + step + ' ' + unit + ' 調整';
  return null;
}

type Items = VendorBatch['items'];
type DeliveryLines = VendorBatch['events'][number]['lines'];

export function batchItemLabel(items: Items, item: Items[number]) {
  const name = item.name.trim().normalize('NFC').toUpperCase();
  if (!items.some(i => i !== item && i.name.trim().normalize('NFC').toUpperCase() === name)) return item.name;
  return item.name + ' · ' + (item.sku || '第 ' + (items.indexOf(item) + 1) + ' 項，舊批無 SKU，請核對原單');
}

// Keep ordered cases/bags as-is, but record partial deliveries in bottles/grams.
export function batchMeasure(item: Items[number]): { unit: string; quantity: number } {
  const { rule } = item;
  const quantity = item.quantity * (rule?.packGrams ?? rule?.contents?.quantity ?? 1);
  if ((rule && rule.unit !== item.unit) || !validAmount(quantity) || !quantity) {
    throw new VendorBatchError('請核對原批次進貨換算與數量');
  }
  return { unit: rule ? purchaseGapUnit(rule) : item.unit, quantity };
}

// Each event is a delta. Receipts may cover earlier dispatches, including a partial balance.
// This tracking calculation never posts an inventory transaction.
export function applyDelivery(items: Items, direct: boolean, lines: DeliveryLines): Items {
  const updates = new Map(lines.map(line => [line.productId, line]));
  if (updates.size !== items.length || updates.size !== lines.length) throw new VendorBatchError('請核對本批品項，不可增減或重複');
  if (!lines.some(line => line.shipped || line.received)) throw new VendorBatchError('請填寫本次新增的寄出或實收數量');
  return items.map(item => {
    const line = updates.get(item.productId);
    if (!line || !validAmount(line.shipped) || !validAmount(line.received)) {
      throw new VendorBatchError('請核對原批次商品與數量，未異動可留白');
    }
    if (direct && line.received) throw new VendorBatchError('廠商直寄只登記寄出，不登記主倉實收');
    const shipped = item.shipped + line.shipped;
    const received = item.received + line.received;
    if (shipped > batchMeasure(item).quantity) throw new VendorBatchError(item.name + ' 累計寄出不可超過叫貨量');
    if (received > shipped) throw new VendorBatchError(item.name + ' 累計實收不可超過已寄出量');
    return { ...item, shipped, received };
  });
}
