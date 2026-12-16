import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLineShopCartSummary } from '../shop-checkout';
import type { LineShopCartItem } from '../chat-session';

function unverifiedItem(
  variantId: string,
  category: 'weekly' | 'five_pack',
  quantity = 1,
): LineShopCartItem {
  return {
    productId: 'product-' + variantId,
    title: '未核准分類商品',
    variantId,
    variantTitle: '單一規格',
    price: 100,
    quantity,
    category,
  };
}

test('RED: weekly category alone never authorizes five-pack eligibility', () => {
  const summary = computeLineShopCartSummary([
    unverifiedItem('weekly-1', 'weekly', 5),
  ]);

  assert.equal(summary.eligibleQuantity, 0);
  assert.equal(summary.discount, 0);
  assert.equal(summary.subtotal, 500);
});

test('RED: five_pack category alone never authorizes five-pack eligibility', () => {
  const summary = computeLineShopCartSummary([
    unverifiedItem('five-pack-1', 'five_pack', 5),
  ]);

  assert.equal(summary.eligibleQuantity, 0);
  assert.equal(summary.discount, 0);
  assert.equal(summary.subtotal, 500);
});

test('RED: four classified packs plus one weekly-only item do not reach the threshold without server evidence', () => {
  const summary = computeLineShopCartSummary([
    unverifiedItem('classified-1', 'five_pack', 4),
    unverifiedItem('weekly-only-1', 'weekly', 1),
  ]);

  assert.equal(summary.eligibleQuantity, 0);
  assert.equal(summary.discount, 0);
  assert.equal(summary.subtotal, 500);
});
