import { normalizeCanonicalSku } from '../products/canonical-sku';
import snapshot from '../shopify/legacy-catalog-reference.snapshot.json';
import { isMadeToOrderHqProduct } from './shipment-advisory';
import { inventoryUnit } from './workbench';

export type PurchaseUnitReference = {
  sourceSku: string;
  unit: 'g' | '隻';
  date: string;
  conflict: boolean;
};

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const unitOf = (value: string) => inventoryUnit(normalize(value));

// Server-side only. Pass the four fields below to the UI, never the source rows.
export function purchaseUnitReference(p: {
  sku: string; sourceSku?: string | null; name: string; unit: string; vendorName: string;
}): PurchaseUnitReference | null {
  const sku = normalizeCanonicalSku(p.sku);
  if (!sku || isMadeToOrderHqProduct(sku)) return null;
  // FUR numbers identify internal records. Only a source SKU or its canonical tier
  // can identify the supplier family. Do not ignore a conflicting family code.
  const family = sku.replace(/-[1-9]\d*(?:G|PC)$/, '');
  const sourceSku = normalizeCanonicalSku(p.sourceSku) ?? family;
  if (family !== sourceSku && !/^FUR-\d{4,}$/.test(sku)) return null;

  const purchases = snapshot.purchaseRows.filter(row => row.sourceSku === sourceSku);
  if (!purchases.length) return null;
  const name = normalize(p.name);
  const vendor = normalize(p.vendorName);
  const master = snapshot.masterItems.filter(row => row.sourceSku === sourceSku);
  if (master.length !== 1 || normalize(master[0].name) !== name) return null;
  const unit = unitOf(purchases[0].unit);
  if (unit !== 'g' && unit !== '隻') return null;
  if (purchases.some(row => normalize(row.name) !== name || normalize(row.vendor) !== vendor
    || unitOf(row.unit) !== unit)) return null;

  const prices = snapshot.priceRows.filter(row => row.sourceSku === sourceSku);
  if (prices.length > 1 || prices.some(row => normalize(row.name) !== name
    || normalize(row.vendor ?? '') !== vendor)) return null;
  const conflict = unitOf(p.unit) !== unit || prices.some(row => unitOf(row.unit) !== unit);
  const date = purchases.reduce((latest, row) => row.date > latest ? row.date : latest, '');
  return { sourceSku, unit, date, conflict };
}
