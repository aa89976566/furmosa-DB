import { batchItemLabel, batchMeasure, VendorBatchError, type VendorBatch } from './vendor-batches';
import { vendorSheetRows } from './vendor-sheet-rows';

type Item = VendorBatch['items'][number];
export type DispatchLine = {
  productId: string; name: string; source: string;
  quantity: number; unit: string; remaining: number;
};
export type DispatchReview = { document: string; lines: DispatchLine[]; errors: string[] };
type VendorIdentity = { name: string; code: string };

const aliases = {
  name: ['品名', '商品', '品項', '產品', '商品名稱', '產品名稱', '品項名稱', '商品品名', 'item name', 'product name'],
  sku: ['sku', '商品sku', '商品 sku', '產品sku', '商品編號', '商品代碼', '品號', '貨號', '商品貨號', '產品貨號', '產品編號', 'item code'],
  quantity: ['本次寄出', '本次寄出量', '本次寄出數量', '寄出數量', '寄出量', '寄貨量', '寄貨數量', '出貨數量', '出貨量', '實際出貨量', '實際出貨數量', '實際寄出數量', '數量', 'quantity', 'qty', 'shipped qty'],
  unit: ['單位', '數量單位', '出貨單位', '寄貨單位', 'unit', 'uom'],
  document: ['單據編號', '出貨單號', '寄貨單號', '出貨單編號', '寄貨單編號', '單號', '運單號碼', '運單號', 'shipping id number', 'shipment id'],
  batch: ['叫貨批號', 'hq 叫貨批號', 'hq批號'],
  vendor: ['廠商', '廠商名稱', '廠商編號', '供應商', '供應商名稱', '供應商編號', 'vendor', 'supplier'],
};
const key = (s?: string | null) => (s ?? '').trim().normalize('NFC').toUpperCase();
const documentKey = (s: string) => s.trim().normalize('NFKC').toUpperCase();
const display = (unit: string) => unit === 'g' ? '克' : unit;
const fail = (message: string): never => { throw new VendorBatchError(message); };

function columns(head: string[]) {
  const headers = head.map(h => h.trim().normalize('NFKC').toLowerCase());
  function locate(field: keyof typeof aliases) {
    const matches = headers.flatMap((s, i) => aliases[field].includes(s) ? [i] : []);
    if (matches.length > 1) fail('「' + aliases[field][0] + '」有多個對應欄，請只保留一欄。');
    return matches[0] ?? -1;
  }
  const name = locate('name'), sku = locate('sku'), quantity = locate('quantity'), unit = locate('unit');
  if (name < 0 && sku < 0 || quantity < 0 || unit < 0) fail('請連同標題貼上「品名或 SKU、寄出數量、單位」三欄。');
  const result = { name, sku, quantity, unit, document: locate('document'), batch: locate('batch'), vendor: locate('vendor') };
  // Never silently pick a generic "quantity" when the sheet has another possible dispatch field.
  const used = new Set(Object.values(result));
  headers.forEach((s, i) => {
    if (used.has(i) || ['實收', '實收量', '實收數量', 'received', 'received qty'].includes(s)) return;
    if (!s || /sku|貨號|品號|品名|商品|產品|廠商|供應商|單號|單編號|批號|單位|數量|寄出|出貨量|寄貨量|件數|重量|箱數|包數|qty|quantity|vendor|supplier|shipment|tracking|item code/i.test(s)) {
      fail('第 ' + (i + 1) + ' 欄可能影響核對，請只保留品名或 SKU、寄出數量、單位及寄貨單號。');
    }
  });
  return result;
}

function match(items: Item[], name: string, sku: string) {
  // A contradictory or ambiguous code must never fall back to a similar name.
  const matches = items.filter(item => sku
    ? key(item.sku) === sku || key(item.sourceSku) === sku
    : key(item.name) === name);
  if (!matches.length) fail('與本批品名或 SKU 不符，請核對原叫貨單。');
  if (matches.length !== 1) fail('本批有多個符合品項，請用唯一的商品 SKU。');
  if (name && key(matches[0].name) !== name) fail('品名與 SKU 指向不同商品，請核對原單。');
  return matches[0];
}

function convert(item: Item, raw: string, rawUnit: string): DispatchLine {
  const { unit, quantity: ordered } = batchMeasure(item);
  const input = rawUnit.toLowerCase();
  const kilograms = ['kg', '公斤', '千克', '㎏'].includes(input);
  const base = kilograms || ['g', '克', '公克'].includes(input) ? 'g' : input;
  // Only conversions captured when this order was placed may be used.
  if (!base || (base !== unit && base !== item.unit)) fail(item.name + ' 的單位不符，請核對叫貨時的規格。');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,3})?$/.test(raw)) fail('數量格式錯誤，請填正整數，公斤最多三位小數。');
  const [whole, fraction] = raw.replace(/,/g, '').split('.');
  if (fraction && !kilograms) fail('除公斤外，寄出數量須為正整數。');
  const count = kilograms ? Number(whole + (fraction ?? '').padEnd(3, '0')) : Number(whole);
  const quantity = count * (base === unit ? 1 : item.rule?.packGrams ?? item.rule?.contents?.quantity ?? 1);
  if (!Number.isSafeInteger(quantity) || quantity <= 0) fail('請核對寄出數量，未寄出的商品請移除該列。');
  const left = ordered - item.shipped;
  if (quantity > left) fail(item.name + ' 超出待寄量，最多還可寄 ' + left + ' ' + display(unit) + '。');
  return { productId: item.productId, name: item.name, source: raw + ' ' + display(rawUnit),
    quantity, unit: display(unit), remaining: left - quantity };
}

// A packing slip is evidence of dispatch only. Never copy a receipt column or raw sheet data.
export function reviewDispatch(batch: VendorBatch, vendor: VendorIdentity, text: string): DispatchReview {
  const [head, ...rows] = vendorSheetRows(text);
  const col = columns(head);
  const review: DispatchReview = { document: '', lines: [], errors: [] };
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    try {
      function read(i: number) {
        if (i < 0) return '';
        const value = row[i].trim();
        if (!value || /^[=+@-]/.test(value)) fail('欄位有空白或公式，請貼上完整的單據資料。');
        return value;
      }
      const source = key(read(col.vendor));
      if (source && source !== key(vendor.name) && source !== key(vendor.code)) fail('廠商與本批不符。');
      const number = read(col.batch);
      if (number && documentKey(number) !== documentKey(batch.number)) fail('叫貨批號與本批不符。');
      const document = read(col.document).normalize('NFKC');
      if (document) {
        if (!/^[\p{L}\p{N} ._#()\/-]{1,80}$/u.test(document)) fail('請核對單據編號，限 80 字以內。');
        if (review.document && documentKey(review.document) !== documentKey(document)) fail('一次只核對一張寄貨單。');
        if (batch.events.some(e => documentKey(e.document) === documentKey(document))) fail('本批已登記這個單號。');
        review.document = document;
      }
      const item = match(batch.items, key(read(col.name)), key(read(col.sku)));
      if (seen.has(item.productId)) fail(item.name + ' 重複出現，請核對後合併為一列。');
      seen.add(item.productId);
      const line = convert(item, read(col.quantity), read(col.unit));
      review.lines.push({ ...line, name: batchItemLabel(batch.items, item) });
    } catch (e) {
      if (!(e instanceof VendorBatchError)) throw e;
      review.errors.push('第 ' + (index + 2) + ' 列 · ' + e.message);
    }
  }
  if (review.errors.length) review.lines = [];
  return review;
}
