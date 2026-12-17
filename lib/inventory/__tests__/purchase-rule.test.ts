import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describePurchaseRule, parsePurchaseRule, purchaseEstimate, purchaseUnits, purchaseGapUnit, estimatePurchaseGap,
  readPurchaseRule, withPurchaseRule, type PurchaseRule,
} from '../purchase-rule';
import { supplyLinks, supplyMode, supplyNotes } from '../supply';

const kilo: PurchaseRule = { unit: 'g', minimum: 1000, step: null, packGrams: null };
const pack: PurchaseRule = { unit: '包', minimum: 1, step: 1, packGrams: 60 };
function parse(unit: string, minimum = '', step = '', grams = '') {
  const form = new FormData();
  form.set('purchaseUnit', unit);
  form.set('purchaseMinimum', minimum);
  form.set('purchaseStep', step);
  form.set('purchasePackGrams', grams);
  return parsePurchaseRule(form);
}

test('商品各自設定，未填不會預設最低一公斤', () => {
  assert.equal(parsePurchaseRule(new FormData()), null);
  assert.equal(parse(''), null);
  assert.deepEqual(parse('g', ' 1000 '), kilo);
  assert.deepEqual(parse('包', '1', '1', '60'), pack);
  for (const unit of purchaseUnits) {
    const rule = parse(unit);
    assert.deepEqual(rule, { unit, minimum: null, step: null, packGrams: null });
    assert.deepEqual(readPurchaseRule(withPurchaseRule(null, rule)), rule);
  }
  assert.equal(describePurchaseRule(kilo), '按克進貨 · 最低 1,000 克');
  assert.match(describePurchaseRule(pack), /每包 60 克.*最低 1 包.*加訂 1 包/);
});

test('拒絕非法進貨單位、注入標記、無單位、錯誤克數和溢位', () => {
  for (const value of ['0', '-1', '+8', '1.3', '1e3', 'Infinity', '2147483648', '3\n[HQ供貨] stock']) {
    assert.throws(() => parse('g', value));
    assert.throws(() => parse('g', '', value));
    assert.throws(() => parse('包', '', '', value));
  }
  assert.throws(() => parse('g', '1000', '', '1'));
  assert.throws(() => parse('', '1'));
  assert.throws(() => parse('斤'));
  assert.throws(() => parse('包', '2147483647', '', '2'));
  assert.throws(() => withPurchaseRule(null, { ...pack, step: 0 }));
  assert.throws(() => withPurchaseRule(null, { ...pack, unit: '包\n[HQ供貨] make' }));
});

test('只更新進貨標記，保留原始備註、商品網址、供貨模式和 LINE 管道', () => {
  const original = '貨源連結：https://example.org/item\r\n[HQ叫貨] line\r\n[HQ供貨] order\r\n提醒 [HQ進貨] 保留\r\n';
  const saved = withPurchaseRule(original, kilo);
  assert.deepEqual(readPurchaseRule(saved), kilo);
  assert.equal(withPurchaseRule(saved, kilo), saved);
  const updated = withPurchaseRule(saved, pack);
  assert.deepEqual(readPurchaseRule(updated), pack);
  assert.equal(withPurchaseRule(updated, null), original);
  assert.equal(supplyLinks(updated).direct, 'https://example.org/item');
  assert.equal(supplyLinks(updated).byLine, true);
  assert.equal(supplyMode('TEST', updated), 'order');
  const moved = supplyNotes('TEST', updated, 'direct', '', '交期', 'auto');
  assert.deepEqual(readPurchaseRule(moved), pack);
  assert.equal(withPurchaseRule(null, null), '');
});

test('多筆、未知或損壞標記不出建議且儲存時不會靜默覆寫', () => {
  const marker = withPurchaseRule(null, kilo);
  for (const bad of [marker + '\n' + marker, marker + '\r\n [HQ進貨] 未知版本', '[HQ進貨] g 10 0 -', '[HQ進貨] g 1000 - 20', '[HQ進貨]']) {
    assert.equal(readPurchaseRule(bad), null);
    assert.throws(() => withPurchaseRule(bad, pack));
    assert.throws(() => withPurchaseRule(bad, null));
  }
});

test('只知道最低量時，缺 40 克最低叫 1,000 克，超過最低量須先確認加訂級距', () => {
  assert.equal(purchaseEstimate(kilo, 0).quantity, 0);
  assert.equal(purchaseEstimate(kilo, 40).quantity, 1000);
  assert.equal(purchaseEstimate(kilo, 40).surplusGrams, 960);
  assert.equal(purchaseEstimate(kilo, 1000).surplusGrams, 0);
  assert.equal(purchaseEstimate(kilo, 1100).quantity, null);
  assert.match(purchaseEstimate(kilo, 1100).message, /加訂級距/);
});

test('加訂級距從最低量起算，只有級距時才從零起算', () => {
  const rule = { ...kilo, step: 300 };
  assert.equal(purchaseEstimate(rule, 40).quantity, 1000);
  assert.equal(purchaseEstimate(rule, 1100).quantity, 1300);
  assert.equal(purchaseEstimate(rule, 1300).quantity, 1300);
  assert.equal(purchaseEstimate(rule, 1301).quantity, 1600);
  assert.equal(purchaseEstimate({ ...rule, minimum: null }, 1100).quantity, 1200);
  assert.equal(purchaseEstimate({ ...kilo, step: 100 }, 1100).quantity, 1100);
  assert.equal(purchaseEstimate({ ...kilo, step: 1000 }, 1100).quantity, 2000);
});

test('以已設定的原包規格換算，缺少克數或級距時不推估', () => {
  assert.equal(purchaseEstimate(pack, 40).quantity, 1);
  assert.equal(purchaseEstimate(pack, 200).quantity, 4);
  assert.equal(purchaseEstimate(pack, 200).surplusGrams, 40);
  assert.equal(purchaseEstimate({ ...pack, minimum: 3, step: 2 }, 200).quantity, 5);
  assert.equal(purchaseEstimate({ ...pack, packGrams: null }, 40).quantity, null);
  assert.equal(purchaseEstimate({ ...kilo, minimum: null }, 40).quantity, null);
  for (const n of [NaN, Infinity, -1, 0.1, 2147483647, 2147483648]) {
    assert.equal(purchaseEstimate(pack, n).quantity, null);
  }
});

test('按瓶、件等進貨單位試算，零缺口、最低量與未知加訂量分開處理', () => {
  for (const unit of purchaseUnits.filter(unit => unit !== 'g')) {
    const rule = parse(unit, '6', '6')!;
    assert.equal(purchaseGapUnit(rule), unit);
    assert.equal(estimatePurchaseGap(rule, 0, unit).quantity, 0);
    const short = estimatePurchaseGap(rule, 2, unit);
    assert.equal(short.quantity, 6);
    assert.equal(short.surplus, 4);
    assert.equal(short.message, '最低可訂 6 ' + unit + '，預計剩餘 4 ' + unit);
    assert.equal(estimatePurchaseGap(rule, 6, unit).surplus, 0);
    assert.equal(estimatePurchaseGap(rule, 7, unit).quantity, 12);
    assert.equal(estimatePurchaseGap(rule, 7, 'g').quantity, null);
    assert.equal(purchaseEstimate(rule, 7).quantity, null);
  }
  assert.equal(estimatePurchaseGap(parse('件', '1', '1')!, 3, '件').quantity, 3);
  assert.equal(estimatePurchaseGap(parse('瓶', '6')!, 2, '瓶').quantity, 6);
  assert.match(estimatePurchaseGap(parse('瓶', '6')!, 7, '瓶').message, /確認加訂/);
  assert.equal(estimatePurchaseGap(parse('瓶')!, 2, '瓶').quantity, null);
});

function cases(unit: string, count: string, grams = '') {
  const values: Record<string, string> = { purchaseUnit: '箱', purchaseMinimum: '1', purchaseStep: '1',
    purchaseContentUnit: unit, purchaseContentQuantity: count, purchasePackGrams: grams };
  return parsePurchaseRule({ get: key => values[key] ?? null })!;
}

test('一箱十二瓶，先換整箱再從最低量加訂，餘量仍按瓶顯示', () => {
  const rule = cases('瓶', '12');
  assert.equal(purchaseGapUnit(rule), '瓶');
  assert.equal(describePurchaseRule(rule), '每箱 12 瓶 · 最低 1 箱 · 每次加訂 1 箱');
  const saved = withPurchaseRule('其他備註', rule);
  assert.deepEqual(readPurchaseRule(saved), rule);
  assert.equal(withPurchaseRule(saved, null), '其他備註');
  assert.equal(estimatePurchaseGap(rule, 13, '瓶').message, '最低可訂 2 箱（共 24 瓶），預計剩餘 11 瓶');
  assert.equal(estimatePurchaseGap(rule, 12, '瓶').quantity, 1);
  assert.equal(estimatePurchaseGap(rule, 12, '瓶').surplus, 0);
  assert.equal(estimatePurchaseGap(rule, 13, '罐').quantity, null);
  assert.equal(estimatePurchaseGap(rule, 13, 'g').quantity, null);
  const larger = { ...rule, minimum: 2, step: 2 };
  assert.equal(estimatePurchaseGap(larger, 25, '瓶').quantity, 4);
  assert.equal(estimatePurchaseGap(larger, 25, '瓶').surplus, 23);
  assert.equal(estimatePurchaseGap({ ...rule, step: null }, 13, '瓶').quantity, null);
  assert.equal(estimatePurchaseGap({ ...rule, step: null }, 11, '瓶').quantity, 1);
  for (const n of [-1, 0.1, NaN, Infinity, 2147483647, 2147483648]) {
    assert.equal(estimatePurchaseGap(rule, n, '瓶').quantity, null);
  }
});

test('拒絕不完整、重複、混合重量與數量的換算設定', () => {
  for (const [unit, qty, grams] of [['瓶',''],['','12'],['箱','12'],['g','12'],['瓶','12','10'],['瓶','0'],['瓶','1.5'],['箱組','12'],['g','']]) {
    assert.throws(() => cases(unit, qty, grams));
  }
  for (const line of ['[HQ進貨] 箱 1 1 - 瓶', '[HQ進貨] 箱 1 1 100 瓶 2', '[HQ進貨] 箱 1 1 - 瓶 0', '[HQ進貨] g 1 1 - 瓶 12']) {
    assert.equal(readPurchaseRule(line), null);
    assert.throws(() => withPurchaseRule(line, kilo));
  }
  assert.throws(() => withPurchaseRule(null, { ...cases('瓶','12'), minimum: 2147483647 }));
  assert.equal(purchaseGapUnit(pack), 'g');
  assert.equal(estimatePurchaseGap(pack, 130, 'g').surplus, 50);
  assert.deepEqual(cases('g', '', '600'), parse('箱','1','1','600'));
});
