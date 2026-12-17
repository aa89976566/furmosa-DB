import assert from 'node:assert/strict';
import test from 'node:test';
import { purchaseUnitReference } from '../purchase-unit-reference';

const chicken = { sku: 'FUR-9999', sourceSku: 'FD-11', name: '雞肉丁凍乾', vendorName: '寵物村', unit: 'g' };

test('14 款採購紀錄只回傳來源碼、採購單位、最近日期及換算提醒，13 款單位相符', () => {
  const rows = [
    ['飽管家', 'DK-02', '鴨肺', 'g'], ['飽管家', 'DK-03', '鴨翅', '隻'],
    ['寵物村', 'FD-07', '柳葉魚凍乾', 'g'], ['寵物村', 'FD-08', '牛肉丁凍乾', 'g'],
    ['寵物村', 'FD-09', '丁香魚凍乾', 'g'], ['寵物村', 'FD-10', '水晶魚凍乾', 'g'],
    ['寵物村', 'FD-11', '雞肉丁凍乾', 'g'], ['寵物村', 'FD-12', '混合蔬果凍乾', 'g'],
    ['Nibo', 'CT-01', '貓草雞肉薄片', 'g'], ['Nibo', 'PK-01', '豬蛋蛋', 'g'],
    ['Nibo', 'PK-02', '豬耳朵片', 'g'], ['Nibo', 'PK-03', '豬耳朵條', 'g'],
    ['Nibo', 'FD-04', '青蛙凍乾', '隻'], ['Nibo', 'FD-06', '鴨脖凍乾', 'g'],
  ] as const;
  const dateByVendor = { 飽管家: '2026-03-16', 寵物村: '2026-03-17', Nibo: '2026-04-08' };
  for (const [vendorName, sourceSku, name, unit] of rows) {
    const result = purchaseUnitReference({ sku: 'FUR-9999', sourceSku, name, vendorName, unit });
    assert.deepEqual(result, { sourceSku, unit, date: dateByVendor[vendorName], conflict: sourceSku === 'FD-06' });
  }
});

test('只接受對應的來源碼或明確規格尾碼，不把零售重量當進貨規格', () => {
  for (const sku of ['FD-11', ' fd-11-30g ', 'FD-11-100G']) {
    const row = { ...chicken, sku, sourceSku: null, unit: '公克' };
    assert.deepEqual(purchaseUnitReference(row), purchaseUnitReference(chicken));
  }
  assert.deepEqual(purchaseUnitReference({ sku: 'DK-03-3PC', name: '鴨翅', vendorName: '飽管家', unit: '隻' }),
    { sourceSku: 'DK-03', unit: '隻', date: '2026-03-16', conflict: false });
  assert.equal(purchaseUnitReference({ ...chicken, unit: '克' })?.conflict, false);
  for (const unit of ['包', '公斤', '隻', '']) {
    assert.equal(purchaseUnitReference({ ...chicken, unit })?.conflict, true);
  }
});

test('拒絕僅憑同名、錯廠商、相近品名、矛盾來源碼及不完整尾碼', () => {
  for (const change of [
    { sourceSku: null }, { sourceSku: '' }, { vendorName: 'QiQi天然寵食' }, { vendorName: '' },
    { name: '雞肉凍乾' }, { name: '品牌｜雞肉丁凍乾' }, { name: '雞肉丁凍乾 30g' },
    { sku: 'FD-10-30G' }, { sku: 'FD-11', sourceSku: 'FD-10' }, { sku: 'QIQI-D01-CHK-001' },
    { sku: 'FD-11-0G' }, { sku: 'FD-11-30G-SAMPLE' }, { sku: 'FD-11-30' }, { sku: 'FUR-0001' },
  ]) assert.equal(purchaseUnitReference({ ...chicken, ...change }), null);
});

test('沒有採購記錄的商品不可從單價或零售規格推定', () => {
  for (const [sku, vendorName, name] of [
    ['DK-01', '飽管家', '鴨喉嚨'], ['DK-05', '飽管家', '鴨喉嚨'],
    ['FD-05', '寵物村', '鵪鶉凍乾'], ['QIQI-D01-CHK-002', 'QiQi天然寵食', '雞柳條凍乾 40g'],
  ]) assert.equal(purchaseUnitReference({ sku, vendorName, name, unit: '隻' }), null);
});
