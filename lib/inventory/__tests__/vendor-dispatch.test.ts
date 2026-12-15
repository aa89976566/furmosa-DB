import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewDispatch } from '../vendor-dispatch';
import type { VendorBatch } from '../vendor-batches';

const vendor = { name: '測試店', code: 'V1' };
function order(): VendorBatch {
  return {
    vendorId: 'v', id: 'b', number: 'PO-1', revision: 'r', created: '', orderUrl: null, dispatchUrl: null, direct: false,
    items: [
      { productId: 'a', sku: 'A', sourceSku: 'FD-1', name: '肉乾', unit: '袋', quantity: 3, shipped: 300, received: 200,
        rule: { unit: '袋', packGrams: 500, minimum: 1, step: 1 } },
      { productId: 'b', sku: 'B', name: '潔牙水', unit: '箱', quantity: 2, shipped: 0, received: 0,
        rule: { unit: '箱', minimum: null, step: null, packGrams: null, contents: { unit: '瓶', quantity: 12 } } },
    ],
    events: [{ document: 'D-1', date: '', lines: [], url: null }],
  };
}
const csv = '品名,寄出數量,單位\n';
function reject(data: string, reason: RegExp, batch = order()) {
  const result = reviewDispatch(batch, vendor, data);
  assert.deepEqual(result.lines, []);
  assert.match(result.errors.join(' '), reason);
}

test('核對整張寄貨單，順序可調，套用叫貨時換算，不讀取實收或備註', () => {
  const batch = order();
  const before = structuredClone(batch);
  const review = reviewDispatch(batch, vendor,
    '寄貨單號\t單位\t出貨數量\t品名\tSKU\t實收\t備註\t廠商\t叫貨批號\n' +
    '0002\t箱\t2\t潔牙水\tb\t20\t不應帶入\t測試店\tpo-1\n' +
    '0002\t袋\t2\t肉乾\tFD-1\t500\t客戶資料\tV1\tPO-1');
  assert.deepEqual(review, { document: '0002', errors: [], lines: [
    { productId: 'b', name: '潔牙水', source: '2 箱', quantity: 24, unit: '瓶', remaining: 0 },
    { productId: 'a', name: '肉乾', source: '2 袋', quantity: 1000, unit: '克', remaining: 200 },
  ] });
  assert.deepEqual(batch, before);
});

test('支援公斤、千分位與部分寄出，按剩餘待寄量核對', () => {
  for (const [qty, unit, expected] of [['1.2','公斤',1200],['0.001','kg',1],['0.501','KG',501],['"1,000"','克',1000],['10','公克',10],['90','g',90]] as const) {
    const result = reviewDispatch(order(), vendor, csv + '肉乾,' + qty + ',' + unit);
    assert.deepEqual(result.errors, []);
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0].quantity, expected);
    assert.equal(result.lines[0].remaining, 1200 - expected);
  }
  reject(csv + '肉乾,1.201,公斤', /超出待寄量/);
  reject(csv + '肉乾,3,袋', /超出待寄量/);
  reject(csv + '潔牙水,25,瓶', /超出待寄量/);
  reject(csv + '潔牙水,1,kg', /單位不符/);
  reject(csv + '肉乾,1,包', /單位不符/);
});

test('同名、重複、不同廠商或批次、不一致品號、已登記與混單皆整份退回', () => {
  const same = order();
  same.items[1].name = '肉乾';
  reject(csv + '肉乾,2,袋', /多個符合/, same);
  const matched = reviewDispatch(same, vendor, 'SKU,數量,單位\nA,2,袋').lines[0];
  assert.equal(matched.productId, 'a');
  assert.equal(matched.name, '肉乾 · A');
  reject(csv + '肉乾,100,克\n肉乾,100,克', /第 3 列.*重複/);
  reject(csv + '肉乾,100,克\n新商品,1,個', /第 3 列.*不符/);
  for (const [key, value, reason] of [['供應商', '其他', /廠商/], ['叫貨批號', 'po-2', /批號/],
    ['SKU', 'B', /不同商品/], ['SKU', 'unknown', /不符/], ['單號', 'Ｄ-１', /已登記/], ['單號', 's!', /編號/]] as const) {
    reject('品名,數量,單位,' + key + '\n肉乾,1,袋,' + value, reason);
  }
  reject('品名,數量,單位,單號\n肉乾,1,袋,1\n潔牙水,1,箱,2', /一張/);
  reject('品名,數量,單位,單號\n肉乾,1,袋,\n潔牙水,1,箱,2', /空白/);
});

test('表中有另一個疑似寄貨量或編號欄時，不能忽略後直接用泛稱數量或品名', () => {
  for (const header of ['實際出貨數量', '廠商實際寄出量', '其他SKU', '原商品編號', '規格單位', '備用寄貨單號']) {
    assert.throws(() => reviewDispatch(order(), vendor, '品名,數量,單位,' + header + '\n肉乾,1,袋,2'), /多個|可能影響/);
  }
  reject('品名,數量,單位,商品SKU\n肉乾,1,袋,B', /不同商品/);
  reject('品名,數量,單位,廠商編號\n肉乾,1,袋,V2', /廠商/);
  reject('品名,數量,單位,運單號碼\n肉乾,1,袋,D-1', /已登記/);
});

test('直寄與舊批次只核對寄出，不從目前商品猜舊 SKU', () => {
  const batch = order();
  batch.direct = true;
  batch.items = [{ productId: 'c', name: '罐頭', unit: '罐', quantity: 20, shipped: 2, received: 0 }];
  const review = reviewDispatch(batch, vendor, 'Item Name,Quantity,Unit,Shipping ID Number,Received\n罐頭,8,罐,No-2,10');
  assert.equal(review.lines[0].remaining, 10);
  assert.ok(!JSON.stringify(review).includes('received'));
  reject('SKU,品名,數量,單位\nC,罐頭,8,罐', /不符/, batch);
});

test('不猜單位、欄位、負數、小數、公式、零、溢位；異常訊息不回傳原檔內容', () => {
  for (const header of ['品名,實收,單位','品名,訂購數量,單位','品名,數量,包裝','商品,數量,數量','品名,寄出數量,出貨量','數量,單位,售價']) {
    assert.throws(() => reviewDispatch(order(), vendor, header + '\n肉乾,1,克'), /標題|多個/);
  }
  for (const n of ['-1', '0', '1e2', '1.2', '=12', '1/3', '99999999999999999999', '"1,2"', '1克']) {
    reject(csv + '肉乾,' + n + ',克', /第 2 列/);
  }
  reject(csv + '肉乾,0.0001,kg', /三位小數/);
  const result = reviewDispatch(order(), vendor, csv + '客人資訊,1,克\n=機密,2,盒');
  assert.equal(result.errors.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /客人資訊|機密/);
});
