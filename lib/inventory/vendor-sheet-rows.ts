import { VendorBatchError } from './vendor-batches';

const maxBytes = 128 * 1024;

function readRow(line: string, separator: string, number: number) {
  const fields: string[] = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const invalidQuote = () => new VendorBatchError('第 ' + number + ' 列引號格式不完整，請確認單一欄位沒有換行');
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\t' && (separator !== '\t' || quoted)) {
      throw new VendorBatchError('請檢查欄位內的定位字元，整份明細須使用同一種分隔方式');
    }
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === separator) {
      fields.push(cell);
      if (fields.length >= 40) throw new VendorBatchError('寄貨明細最多 40 欄，請只保留核對需要的欄位');
      cell = '';
      closed = false;
    } else if (closed || (ch === '"' && cell)) throw invalidQuote();
    else if (ch === '"') quoted = true;
    else cell += ch;
  }
  if (quoted) throw invalidQuote();
  fields.push(cell);
  if (!fields.some(value => value.trim())) throw new VendorBatchError('請移除第 ' + number + ' 列的空白列');
  return fields;
}

// Keep cell strings intact. Interpretation of names, quantities and units belongs to the batch matcher.
export function vendorSheetRows(text: string): string[][] {
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) {
    throw new VendorBatchError('寄貨明細不可超過 128 KiB，請縮小範圍');
  }
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (/(?![\t\n])[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\uFFFD]/u.test(source)) {
    throw new VendorBatchError('明細含隱藏或無法辨識的字元，請重新複製或使用 UTF-8 CSV');
  }
  const lines = source.split('\n');
  const first = lines.findIndex(line => line.trim());
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (first < 0 || lines.length - first < 2) throw new VendorBatchError('請包含欄位標題和至少 1 筆寄貨明細');
  if (lines.length - first > 101) throw new VendorBatchError('每次最多核對 100 筆寄貨明細');

  // Sheets uses tabs even when an amount or name contains a comma.
  const separator = lines[first].includes('\t') ? '\t' : ',';
  const rows = lines.slice(first).map((line, i) => readRow(line, separator, i + 1));
  if (rows[0].length < 2) throw new VendorBatchError('請複製多欄試算表或使用逗號分隔的 CSV');
  const bad = rows.findIndex(row => row.length !== rows[0].length);
  if (bad >= 0) throw new VendorBatchError('第 ' + (bad + 1) + ' 列欄數與標題不符，請核對分隔符號');
  return rows;
}
