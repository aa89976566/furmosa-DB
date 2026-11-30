import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pageSource = readFileSync(
  new URL('../../../app/(main)/products/[id]/page.tsx', import.meta.url),
  'utf8',
);

const formSource = readFileSync(
  new URL('../../../app/(main)/products/[id]/product-form.tsx', import.meta.url),
  'utf8',
);

const layoutSource = readFileSync(
  new URL('../../../app/(main)/products/[id]/product-detail-layout.tsx', import.meta.url),
  'utf8',
);

test('product detail keeps the daily editing surface compact', () => {
  assert.match(layoutSource, /規格（\{count\}）/);
  assert.match(layoutSource, /商品資訊/);
  assert.match(layoutSource, /form="hq-product-details"/);
  assert.match(pageSource, /<dt[^>]*>售價<\/dt>/);
  assert.match(pageSource, /開啟 LINE.*前往購買/);
  assert.doesNotMatch(pageSource, /ShopifyProductPushForm/);
  assert.doesNotMatch(pageSource, /label="毛利區間"/);
  assert.match(pageSource, /<summary[^>]*>[\s\S]*供應與庫存/);
  assert.match(pageSource, /<summary[^>]*>[\s\S]*庫存紀錄/);
});

test('low-frequency product settings use progressive disclosure', () => {
  assert.match(formSource, /<summary[^>]*>[\s\S]*進階設定/);
  assert.match(formSource, /<summary[^>]*>[\s\S]*店家合作設定/);
  assert.match(formSource, /label="商品名稱"/);
  assert.match(formSource, /label="商品類型"/);
  assert.match(formSource, /label="口味／主要原料"/);
  assert.doesNotMatch(formSource, /商品類型會提供分潤建議/);
  assert.doesNotMatch(formSource, /商務等級目前不影響佣金建議/);
});
