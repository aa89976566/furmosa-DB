import test from 'node:test';
import assert from 'node:assert/strict';
import { VendorBatchError } from '../vendor-batches';
import { vendorSheetRows } from '../vendor-sheet-rows';

function rejects(input: string, reason: RegExp) {
  assert.throws(() => vendorSheetRows(input), (e: unknown) =>
    e instanceof VendorBatchError && reason.test(e.message) && !e.message.includes('保密'));
}

test('試算表貼上保留欄位順序、千分位、空欄、前導零與原字串', () => {
  assert.deepEqual(vendorSheetRows('\uFEFF\r\n數量\t貨號\t名稱\t備註\r\n1,000\t001\t"肉""乾"\t\r\n\t009\t蝦,魚\t=1+2\r\n \n'), [
    ['數量', '貨號', '名稱', '備註'], ['1,000', '001', '肉"乾', ''], ['', '009', '蝦,魚', '=1+2'],
  ]);
});

test('CSV 支援引號內逗號與雙引號跳脫，空欄與空白不移位', () => {
  assert.deepEqual(vendorSheetRows('\uFEFF"品名",SKU,數量,單位,備註\n"雞,牛""肉""",,"1,000", 克 ,\n'), [
    ['品名', 'SKU', '數量', '單位', '備註'], ['雞,牛"肉"', '', '1,000', ' 克 ', ''],
  ]);
});

test('拒絕破損引號、跨行、隱藏控制字元與混合分隔符，不外洩原文', () => {
  for (const row of ['"保密,2', '保"密,2', '"保密"x,2', '"保密\n內容",2', '"保密""",2"']) {
    rejects('品名,數量\n' + row, /引號/);
  }
  for (const ch of ['\u0000', '\u000b', '\r', '\u007f', '\u0085', '\u200B', '\u2028', '\u202E', '\uFEFF', '\uFFFD', '\t']) {
    rejects('品名,數量\n保密,' + ch + '1', /字元|分隔/);
  }
  rejects('品名\t數量\n"保密\t乙"\t2', /字元|分隔/);
});

test('空檔、只有表頭、無法判斷欄位、列中斷及欄數不一都不接受', () => {
  for (const text of ['', ' \t\n', '\uFEFF', '品名,數量\n']) rejects(text, /標題/);
  for (const row of ['保密', '保密,1,000', '保密,1\n\n乙,2', '保密,1\n,\n乙,2']) {
    rejects('品名,數量\n' + row, /欄|空白/);
  }
  rejects('品名\n保密', /欄/);
});

test('100 筆、40 欄與 UTF-8 128 KiB 皆含邊界，超限即拒絕', () => {
  const many = (cols: number, rows: number) => Array(rows + 1).fill(Array(cols).fill('欄').join(',')).join('\n');
  assert.equal(vendorSheetRows(many(40, 100)).length, 101);
  rejects(many(41, 1), /40/);
  rejects(many(2, 101), /100/);
  const full = 'a,b\n1,' + '甲'.repeat(43688) + 'ab';
  assert.equal(new TextEncoder().encode(full).length, 128 * 1024);
  assert.equal(vendorSheetRows(full).length, 2);
  rejects(full + 'a', /128/);
});
