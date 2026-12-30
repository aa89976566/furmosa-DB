import assert from 'node:assert/strict';
import test from 'node:test';
import { productSearchWhere } from '../../site-search';

const management = { managementCategoryLabels: { treats: '零食', freeze_dried: '凍乾' } };
const json = (value: unknown) => JSON.stringify(value);

test('HQ management search includes active variant SKU and name, while legacy consumers retain their original scope', () => {
  const predicate = productSearchWhere('CK-VARIANT', management);
  const legacy = productSearchWhere('CK-VARIANT');
  assert.match(json(predicate), /"priceTiers":\{"some":\{"status":\{"not":"archived"\},"OR":\[/);
  assert.match(json(predicate), /"shopifySku":\{"contains":"CK-VARIANT","mode":"insensitive"\}/);
  assert.match(json(predicate), /"variantName":\{"contains":"CK-VARIANT","mode":"insensitive"\}/);
  assert.doesNotMatch(json(legacy), /priceTiers/);
});

test('HQ management query combines product, flavour and weight terms including full-width digits and 公克', () => {
  const result = productSearchWhere('雞霸 牛肉紫薯 ５０ 公克', management);
  const clauses = (result?.OR?.[0]?.AND ?? []) as Array<unknown>;
  assert.equal(clauses.length, 3);
  assert.match(json(clauses[0]), /"name":\{"contains":"雞霸"/);
  assert.match(json(clauses[1]), /"variantName":\{"contains":"牛肉紫薯"/);
  assert.match(json(clauses[2]), /"weightGrams":50/);
});

test('HQ management search preserves legacy aliases and category labels, and blank searches stay unfiltered', () => {
  assert.match(json(productSearchWhere('貓草雞肉乾', management)), /貓草雞肉薄片/);
  assert.match(json(productSearchWhere('凍乾', management)), /"category":"freeze_dried"/);
  assert.equal(productSearchWhere('  ', management), undefined);
});

test('HQ management flavour abbreviations preserve canonical result, all terms, weight and legacy scope', () => {
  for (const [short, canonical] of [['牛紫薯', '牛肉紫薯'], ['羊蘋果', '羊肉蘋果']]) {
    const result = productSearchWhere('雞霸 ' + short + ' ５０ 公克', management);
    assert.equal(result?.OR?.length, 2);
    for (const [index, term] of [short, canonical].entries()) {
      const clauses = (result?.OR?.[index]?.AND ?? []) as Array<unknown>;
      assert.equal(clauses.length, 3);
      assert.ok(json(clauses[0]).includes('"contains":"雞霸"'));
      assert.ok(json(clauses[1]).includes('"variantName":{"contains":"' + term + '"'));
      assert.match(json(clauses[2]), /"weightGrams":50/);
    }
    assert.ok(!json(productSearchWhere(short)).includes(canonical));
  }
});
