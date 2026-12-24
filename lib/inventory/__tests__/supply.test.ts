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

test('核實的 LINE 供應商依完整名稱比對，既有商品網址保留為參考，不變更備貨方式', () => {
  for (const name of ['QiQi天然寵食', ' QIQI ', '寵物村', 'Nibo']) {
    const notes = '貨源連結：https://example.org/ref';
    const links = supplyLinks(notes, null, name);
    assert.equal(links.byLine, true);
    assert.equal(links.lineReady, true);
    assert.equal(links.missing, false);
    assert.equal(links.direct, 'https://example.org/ref');
    assert.equal(links.contact, null);
    assert.equal(supplyMode('X', notes), 'unknown');
  }
  assert.equal(supplyLinks(null, null, 'Nibo 代理').byLine, false);
  assert.equal(supplyLinks(null, null, 'QiQi天然寵食少量分裝').byLine, false);
  assert.equal(supplyLinks(null, null, null).missing, true);
});

test('LINE 文字不需要網址，但缺乏叫貨對象時持續提醒', () => {
  const missing = supplyLinks('貨源：LINE', '貨源：https://example.org/shop');
  assert.equal(missing.byLine, true);
  assert.equal(missing.contactIsLine, false);
  assert.equal(missing.missing, true);
  const recorded = supplyLinks(null, '採購管道：LINE 叫貨', '同意的供應商');
  assert.equal(recorded.lineReady, true);
  assert.equal(recorded.missing, false);
  assert.equal(supplyLinks('貨源：LINE', '貨源：https://line.me/R/ti/p/demo').lineReady, true);
  assert.equal(supplyLinks('貨源：https://example.org/product', '貨源：https://lin.ee/channel').byLine, false);
});

test('每件商品可以個別更改叫貨管道，不覆寫提醒、商品參考頁或出貨設定', () => {
  const note = '貨源：https://example.org/item\n原有備註';
  const link = supplyNotes('X', note, 'direct', '', '先核對', 'line');
  assert.equal(supplyLinks(link, null, '供應商').byLine, true);
  assert.equal(supplyLinks(link).missing, true);
  const web = supplyNotes('X', link, 'direct', '', '先核對', 'web');
  assert.equal(supplyMode('X', web), 'direct');
  assert.equal(supplyLinks(web, null, 'Nibo').byLine, false);
  assert.equal(supplyLinks(web).direct, 'https://example.org/item');
  assert.equal(supplyHint(web), '先核對');
  assert.equal(supplyNotes('X', web, 'unknown', '', '', 'auto'), note);
  assert.throws(() => supplyNotes('X', null, 'order', 'https://lin.ee/sample', '', 'web'));
  assert.throws(() => supplyNotes('X', null, 'order', '', '', 'invalid'));
});

test('保留商品頁與 LINE 連結，更新其中一項不影響另一項或既有註記', () => {
  const page = '採購連結：https://example.org/item｜選 30 克';
  const both = supplyNotes('X', page, 'order', 'https://lin.ee/a', '', 'line');
  assert.ok(both.includes(page));
  assert.equal(supplyLinks(both).direct, 'https://example.org/item');
  assert.equal(supplyLinks(both).contact, 'https://lin.ee/a');
  assert.equal(supplyLinks(both).lineReady, true);
  const updated = supplyNotes('X', both, 'order', 'https://example.org/other', '', 'web');
  assert.ok(updated.includes('https://example.org/other｜選 30 克'));
  assert.equal(supplyLinks(updated).byLine, false);
  assert.equal(supplyLinks(updated).contact, 'https://lin.ee/a');
  const line = supplyNotes('X', updated, 'order', 'https://lin.ee/b', '', 'auto');
  assert.equal(supplyLinks(line).byLine, true);
  assert.equal(supplyLinks(line).contact, 'https://lin.ee/b');
  assert.equal(supplyLinks(line).direct, 'https://example.org/other');
  assert.equal(supplyNotes('X', line, 'order', 'https://example.org/other', '', 'auto'), line);
});
