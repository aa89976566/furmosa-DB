import test from 'node:test';
import assert from 'node:assert/strict';
import { applySupplySettings, preserveSupplySettings, supplySettings, visibleProductNotes } from '../supply-settings';

function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [k,v] of Object.entries({
    purchaseFields: '1', mode: 'order', channel: 'line', link: 'https://lin.ee/sample', hint: '先問交期',
    purchaseUnit: 'g', purchaseMinimum: '1000', purchaseStep: '100', ...values,
  })) data.set(k, v);
  return data;
}
const product = { id: 'one', sku: 'sku-01', updatedAt: new Date(), vendor: { name: 'Nibo', notes: '廠商內部資料', status: 'active' } };
const original = '貨源連結：https://example.org/item\n商品內部資料';

test('同廠商可逐品設定進貨規則，保留原始網頁與 LINE，傳回資料不帶內部備註', () => {
  const a = supplySettings({ ...product, notes: applySupplySettings(product.sku, original, form()) });
  const b = supplySettings({ ...product, id: 'two', sku: 'sku-02', notes: applySupplySettings('sku-02', original,
    form({ channel: 'web', purchaseUnit: '箱', purchaseMinimum: '3', purchaseStep: '1' })) });
  assert.equal(a.links.byLine, true);
  assert.equal(a.links.direct, 'https://example.org/item');
  assert.equal(a.links.contact, 'https://lin.ee/sample');
  assert.deepEqual(a.rule, { unit: 'g', minimum: 1000, step: 100, packGrams: null });
  assert.equal(b.links.byLine, false);
  assert.deepEqual(b.rule, { unit: '箱', minimum: 3, step: 1, packGrams: null });
  assert.doesNotMatch(JSON.stringify([a,b]), /內部資料/);
  assert.equal(supplySettings({ ...product, notes: null }).rule, null);
});

test('編輯商品備註不會清除或覆寫進貨規則，可獨立取消進貨規格', () => {
  const notes = applySupplySettings(product.sku, original, form());
  const visible = visibleProductNotes(notes);
  assert.doesNotMatch(visible, /\[HQ/);
  assert.equal(visible, '商品內部資料');
  const changed = preserveSupplySettings(notes, '備註重填', 'https://example.org/new');
  const links = supplySettings({ ...product, notes: changed }).links;
  assert.equal(links.contact, 'https://lin.ee/sample');
  assert.equal(links.direct, 'https://example.org/new');
  const updated = preserveSupplySettings(notes, visible + '\n備註更新');
  assert.deepEqual(supplySettings({ ...product, notes: updated }), supplySettings({ ...product, notes }));
  assert.throws(() => preserveSupplySettings(notes, '[HQ進貨] g 10 5 -'));
  const cleared = applySupplySettings(product.sku, updated, form({ purchaseUnit: '', purchaseMinimum: '', purchaseStep: '' }));
  const saved = supplySettings({ ...product, notes: cleared });
  assert.equal(saved.rule, null);
  assert.equal(saved.links.channel, 'line');
  assert.match(cleared, /備註更新/);
});

test('新商品不預設一公斤。有缺欄或錯誤資料時不儲存', () => {
  const blank = form({ purchaseUnit: '', purchaseMinimum: '', purchaseStep: '', mode: 'unknown', channel: 'auto', link: '', hint: '' });
  assert.equal(applySupplySettings(product.sku, null, blank), '');
  blank.delete('purchaseUnit');
  assert.throws(() => applySupplySettings(product.sku, original, blank));
  assert.throws(() => applySupplySettings(product.sku, original, form({purchaseStep:'-5'})));
  assert.throws(() => applySupplySettings(product.sku, original, form({channel:'x'})));
});

test('換算設定與試算隔離，舊表單或重複欄位不能誤清箱內規格', () => {
  const box = form({ purchaseUnit: '箱', purchaseMinimum: '2', purchaseStep: '1',
    purchaseContentUnit: '瓶', purchaseContentQuantity: '12', gap: '9999' });
  const notes = applySupplySettings(product.sku, original, box);
  assert.doesNotMatch(notes, /9999/);
  const saved = supplySettings({ ...product, notes });
  assert.deepEqual(saved.rule?.contents, { unit: '瓶', quantity: 12 });
  assert.equal(saved.links.contact, 'https://lin.ee/sample');
  assert.equal(saved.links.direct, 'https://example.org/item');
  const edit = preserveSupplySettings(notes, '備註重填');
  assert.deepEqual(supplySettings({ ...product, notes: edit }).rule, saved.rule);
  box.append('purchaseContentQuantity', '30');
  assert.throws(() => applySupplySettings(product.sku, notes, box));
  box.delete('purchaseContentQuantity');
  box.delete('purchaseContentUnit');
  assert.throws(() => applySupplySettings(product.sku, notes, box));
  box.set('purchaseContentUnit', '');
  const whole = applySupplySettings(product.sku, notes, box);
  assert.deepEqual(supplySettings({ ...product, notes: whole }).rule, { unit: '箱', minimum: 2, step: 1, packGrams: null });
});
