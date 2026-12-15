import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describePurchaseRule, parsePurchaseRule, purchaseEstimate, purchaseUnits,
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
