import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatFlavourLabel,
  formatRefillSize,
  parseOptionalRefillWeight,
  REFILL_INTRO_COPY,
  REFILL_INTRO_PRODUCTS,
  REFILL_PLAN_FAQ,
  REFILL_PLAN_RULES,
  DEFAULT_REFILL_FLAVOURS,
} from '../refill-plan-content';

describe('refill plan content', () => {
  it('keeps formal prices and points rules', () => {
    assert.equal(REFILL_PLAN_RULES.firstJarPrice, 129);
    assert.equal(REFILL_PLAN_RULES.exchangePrice, 99);
    assert.equal(REFILL_PLAN_RULES.pointsPerJar, 1);
    assert.equal(REFILL_PLAN_RULES.pointsForDiscount, 10);
    assert.equal(REFILL_PLAN_RULES.discountAmountDefault, 200);
    assert.match(REFILL_PLAN_RULES.stockDisclaimer, /庫存/);
  });

  it('has the three current refill products', () => {
    assert.equal(DEFAULT_REFILL_FLAVOURS.length, 3);
    assert.equal(formatFlavourLabel('牛肉凍乾', 20), '牛肉凍乾｜20g');
    assert.deepEqual(DEFAULT_REFILL_FLAVOURS.map((item) => item.name), ['棒棒牛', '菜菜雞', '脆脆鴨']);
  });

  it('FAQ covers price, empty jar, serial, points', () => {
    const joined = REFILL_PLAN_FAQ.map((f) => `${f.question}${f.answer}`).join('\n');
    assert.match(joined, /129/);
    assert.match(joined, /99/);
    assert.match(joined, /空罐/);
    assert.match(joined, /8 位/);
    assert.match(joined, /10 點/);
    assert.match(joined, /200/);
    assert.ok(REFILL_PLAN_FAQ.length >= 9);
  });

  it('intro CTA labels are concrete', () => {
    assert.equal(REFILL_INTRO_COPY.ctaStart, '線上預購換罐');
    assert.equal(REFILL_INTRO_COPY.ctaFlavours, '看本期口味');
    assert.equal(REFILL_INTRO_COPY.ctaStores, '查看合作店');
  });

  it('keeps the approved three-product public introduction', () => {
    assert.deepEqual(
      REFILL_INTRO_PRODUCTS.map(({ name, size }) => ({ name, size })),
      [
        { name: '棒棒牛', size: '5條／罐' },
        { name: '菜菜雞', size: '5條／罐' },
        { name: '脆脆鴨', size: '27g／罐' },
      ],
    );
    assert.match(REFILL_INTRO_PRODUCTS[0].description, /鴨喉嚨.*牛肉.*蔬菜凍乾/);
    assert.match(REFILL_INTRO_PRODUCTS[1].description, /鴨喉嚨.*雞肉.*蔬菜凍乾.*低溫烘乾/);
    assert.match(REFILL_INTRO_PRODUCTS[2].description, /鴨喉 12g.*鴨肺 15g/);
    assert.ok(REFILL_INTRO_PRODUCTS.every((item) => item.fulfillmentNote === '預訂後製作・依合作店供應'));
    assert.equal(REFILL_INTRO_COPY.pointsHeadline, '每瓶新罐輸入 8 位序號，累積 1 點');
    assert.match(REFILL_INTRO_COPY.pointsReward, /10 點.*NT\$200/);
    assert.match(REFILL_INTRO_COPY.notes.join('\n'), /第一罐與續罐.*8 位序號.*1 點/);
    assert.doesNotMatch(REFILL_INTRO_COPY.notes.join('\n'), /首罐不計點/);
    assert.match(REFILL_INTRO_COPY.notes.join('\n'), /同一間店家/);
  });
});


describe('jar-count flavours without declared grams', () => {
  it('accepts an omitted weight without inventing physical grams', () => {
    assert.equal(parseOptionalRefillWeight(null), 0);
    assert.equal(parseOptionalRefillWeight(''), 0);
    assert.equal(parseOptionalRefillWeight('  '), 0);
    assert.equal(parseOptionalRefillWeight('0'), 0);
    assert.equal(parseOptionalRefillWeight('20'), 20);
    for (const value of ['-1', '1.5', 'NaN', 'Infinity', 'not grams']) {
      assert.equal(parseOptionalRefillWeight(value), null);
    }
  });
  it('shows jars rather than 0g in inventory, choices and delivery labels', () => {
    assert.equal(formatRefillSize(0), '1罐');
    assert.equal(formatFlavourLabel('綜合凍乾', 0), '綜合凍乾｜1罐');
    assert.equal(formatFlavourLabel('牛肉凍乾', 20), '牛肉凍乾｜20g');
  });
});
