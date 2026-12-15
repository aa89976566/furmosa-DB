import test from 'node:test';
import assert from 'node:assert/strict';
import { isNonStock, stockGapGrams, supplyMode, supplyNotes, supplyLinks, supplyHint } from '../supply';
import { purchaseSource } from '../../products/purchase-source';

test('既有寄賣或網購備註不會自動改動盤點規則', () => {
  for (const note of [undefined, '廠商直寄，供應商寄賣', '蝦皮採購：https://example.org/item', '[HQ供貨] stock\n[HQ供貨] direct']) {
    assert.equal(supplyMode('OTHER', note), 'unknown');
    assert.equal(isNonStock(supplyMode('OTHER', note)), false);
  }
  assert.equal(supplyMode(' fur-0001 ', '[HQ供貨] stock'), 'make');
  assert.throws(() => supplyNotes('BF-03-30G', null, 'direct', '', ''));
  assert.throws(() => supplyNotes('X', '[HQ供貨] unrecognised', 'stock', '', ''));
});

test('供貨方式可更改及重設，原訂購網址與商品備註保留', () => {
  const notes = '採購連結：https://example.org/item?a=1&b=2\n備註：其他資料';
  let changed = supplyNotes('X', notes, 'order', '', '選 80 抽');
  assert.equal(supplyHint(changed), '選 80 抽');
  assert.equal(supplyMode('X', changed), 'order');
  assert.equal(supplyNotes('X', changed, 'unknown', '', ''), notes);
  changed = supplyNotes('X', changed, 'direct', 'https://lin.ee/sample', '先問交期');
  assert.equal(supplyMode('X', changed), 'direct');
  assert.equal(supplyHint(changed), '先問交期');
  assert.equal(purchaseSource(changed).url, 'https://lin.ee/sample');
  assert.match(changed, /備註：其他資料/);
  assert.doesNotMatch(changed, /example.org|80 抽/);
  assert.equal(supplyNotes('X', changed, 'direct', 'https://lin.ee/sample', '先問交期'), changed);
});

test('商品直連與廠商聯絡頁獨立顯示，LINE 不當成商品', () => {
  const vendor = '貨源：https://example.org/';
  assert.equal(supplyLinks(null, vendor).direct, null);
  assert.equal(supplyLinks('貨源：https://lin.ee/sample', vendor).contact, 'https://lin.ee/sample');
  const links = supplyLinks('蝦皮採購：https://example.org/item', '貨源：https://line.me/R/ti/p/demo');
  assert.equal(links.direct, 'https://example.org/item');
  assert.equal(links.contactIsLine, true);
  assert.equal(supplyLinks('貨源：LINE').line, true);
});

test('拒絕不安全網址、無效方式與跨行覆寫', () => {
  for (const url of ['javascript:alert(1)', 'https://user:pass@example.com', 'https://', 'https://example.org/\n[HQ供貨] stock', 'https://bad host']) {
    assert.throws(() => supplyNotes('X', null, 'order', url, ''));
  }
  assert.throws(() => supplyNotes('X', null, 'toString', '', ''));
  for (const hint of ['提醒\n[HQ供貨] direct', '字'.repeat(121)]) assert.throws(() => supplyNotes('X', null, 'stock', '', hint));
});

test('可信同單位需求才估算缺口，待收量不再重複採購', () => {
  assert.equal(stockGapGrams(100, 500, 300, true), 100);
  assert.equal(stockGapGrams(100, 500, 450, true), 0);
  assert.equal(stockGapGrams(100, 500, 300, false), null);
  assert.equal(stockGapGrams(-2, 500, 300, true), null);
  assert.equal(stockGapGrams(200, 500, NaN, true), null);
});
