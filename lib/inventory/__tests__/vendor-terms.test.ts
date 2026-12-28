import test from 'node:test';
import assert from 'node:assert/strict';
import { inquiryFields, needsReview, termGaps, termsInquiry } from '../vendor-terms';
import { vendorGuide } from '../vendor-order-guide';

const guide = vendorGuide({ name: '寵物村', notes: null });
const product = (id: string, extra = '', mode = 'order') => ({
  ...guide.setup({ sku: 'TEST', notes: '[HQ供貨] ' + mode + '\n' + extra }),
  name: '示意商品' + id, id, sku: 'private-sku', cost: 456, notes: '不對外的交期', pending: 78,
});
const a = product('a');
const b = product('b', '[HQ進貨] g 1000 - -');
const c = product('c', '[HQ進貨] 箱 1 1 - 瓶 12');
const minimumOnly = product('x', '[HQ進貨] 包 - 2 -');

test('可登記的商品仍可缺最低量或加訂量，供貨方式獨立核對，排除現做', () => {
  assert.deepEqual(termGaps(a), ['進貨單位', '最低叫貨量', '每次加訂量']);
  assert.deepEqual(termGaps(b), ['每次加訂量']);
  assert.deepEqual(termGaps(product('d', '[HQ進貨] 包 - 2 -')), ['最低叫貨量']);
  assert.equal(needsReview(c), false);
  assert.equal(needsReview({ ...c, mode: 'unknown' }), true);
  assert.equal(needsReview({ ...a, mode: 'make' }), false);
});
test('詢問僅列本廠商勾選項目及尚缺欄位，不帶出內部紀錄或假設數量', () => {
  const { text, error } = termsInquiry([a,b,c], [b.id]);
  assert.equal(error, '');
  assert.match(text, /只詢問，不下單/);
  assert.match(text, /示意商品b（每次加訂量）/);
  assert.doesNotMatch(text, /示意商品[ac]|最低叫貨量|private|456|1000|78|交期|https?:/);
  assert.deepEqual(termsInquiry([a], []), { text: '', error: '' });
  assert.match(termsInquiry([{ ...c, mode: 'unknown' }], ['c']).text, /寄給匠寵/);
});
test('最低叫貨量自行設定，未勾選時不向廠商詢問最低量或混品門檻', () => {
  const { text, error } = termsInquiry([a,b,c], [a.id, b.id]);
  assert.equal(error, '');
  assert.match(text, /示意商品a（進貨單位、每次加訂量）/);
  assert.match(text, /示意商品b（每次加訂量）/);
  assert.doesNotMatch(text, /最低|混品|1000|private|456|交期/);
  assert.equal(needsReview(minimumOnly), true);
  assert.deepEqual(inquiryFields(minimumOnly, false), []);
  const noQuestion = termsInquiry([minimumOnly], [minimumOnly.id]);
  assert.equal(noQuestion.text, '');
  assert.ok(noQuestion.error);
  const modeOnly = termsInquiry([{ ...minimumOnly, mode: 'unknown' }], [minimumOnly.id]);
  assert.match(modeOnly.text, /寄給匠寵/);
  assert.doesNotMatch(modeOnly.text, /最低|混品|數量|每箱/);
});
test('勾選後只對缺最低量的品項詢問，不公開已設定的門檻或加訂量', () => {
  const { text, error } = termsInquiry([a,b,minimumOnly], [a.id, b.id, minimumOnly.id], true);
  assert.equal(error, '');
  assert.match(text, /示意商品a（進貨單位、最低叫貨量、每次加訂量）/);
  assert.match(text, /示意商品b（每次加訂量）/);
  assert.match(text, /示意商品x（最低叫貨量）/);
  assert.match(text, /混品/);
  assert.doesNotMatch(text, /1000|private|456|交期/);
  assert.doesNotMatch(termsInquiry([b], [b.id], true).text, /最低|混品|1000/);
  assert.deepEqual(inquiryFields(minimumOnly, true), ['最低叫貨量']);
  assert.match(termsInquiry([minimumOnly], [minimumOnly.id], true).text, /示意商品x（最低叫貨量）/);
});
test('避免把失效商品、不同窗口、同名商品合成同一封詢問', () => {
  const other = product('d', '貨源：https://lin.ee/sample');
  for (const [items, ids] of [
    [[a], ['foreign']], [[a,other], ['a','d']], [[c], ['c']], [[a,{ ...b, name: a.name }], ['a','b']],
    [[a,product('w', '[HQ叫貨] web\n貨源：https://example.org/')], ['a','w']],
    [[{ ...a, name: 'https://example.invalid/' }], ['a']],
  ] as [typeof a[], string[]][]) {
    for (const askMinimum of [false, true]) {
      const result = termsInquiry(items, ids, askMinimum);
      assert.ok(result.error);
      assert.equal(result.text, '');
    }
  }
});

test('有進貨單位仍缺級距時可登記，但仍列待核對，與完全未設定商品分開計數', () => {
  const summary = guide.summary([
    { sku: 'A', notes: '[HQ供貨] order\n[HQ進貨] g 1000 - -' },
    { sku: 'B', notes: '[HQ供貨] order' },
    { sku: 'C', notes: '[HQ供貨] order\n[HQ進貨] 盒 2 2 -' },
  ]);
  assert.equal(summary.ready, 2);
  assert.equal(summary.incomplete, 1);
  assert.equal(summary.missing, 1);
});
