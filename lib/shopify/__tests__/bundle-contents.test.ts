import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveShopifyBundleDisplay } from '@/lib/shopify/bundle-contents';

function snapshot(variantTitle: string) {
  return {
    schemaVersion: 1,
    order: {
      line_items: [
        {
          title: '貝貝團購好友限定優惠',
          variant_title: variantTitle,
          quantity: 1,
        },
      ],
    },
  };
}

describe('Shopify 組合商品內容', () => {
  it('人氣款顯示實際內容物', () => {
    assert.deepEqual(
      resolveShopifyBundleDisplay(snapshot('人氣款'), '貝貝團購好友限定優惠', 1),
      {
        variantLabel: '人氣款',
        contentsLabel: '原味雞霸 ×3 片、豬耳朵片 30g ×1 份',
      },
    );
  });

  it('多組訂單會換算內容物總數', () => {
    assert.equal(
      resolveShopifyBundleDisplay(snapshot('豪華款'), '貝貝團購好友限定優惠', 2)
        ?.contentsLabel,
      '原味雞霸 ×6 片、豬蛋蛋 30g ×2 份',
    );
  });

  it('未知方案不猜測內容', () => {
    assert.equal(
      resolveShopifyBundleDisplay(snapshot('未設定方案'), '貝貝團購好友限定優惠', 1),
      null,
    );
  });

  it('雞牛雙排團購組依來源 SKU 顯示五款共七件', () => {
    const title = '餒魯的愛｜雞牛雙排凍乾組';
    const line = { title, sku: 'FM-GROUP-CHICKEN-BEEF-800', quantity: 1 };
    const source = { schemaVersion: 1, order: { line_items: [line] } };
    assert.deepEqual(resolveShopifyBundleDisplay(source, title, 1), {
      variantLabel: '團購組',
      contentsLabel: '雞霸雞排 50g ×2 片、牛排（瘦牛肉） 50g ×2 片、雞肉丁凍乾 30g ×1 包、牛肉丁凍乾 30g ×1 包、牛肉地瓜乾 30g ×1 包',
    });
    line.sku = 'UNRELATED';
    assert.equal(resolveShopifyBundleDisplay(source, title, 1), null);
  });

  it('優先使用出貨時保存的內容快照並換算總數', () => {
    assert.equal(
      resolveShopifyBundleDisplay(
        snapshot('人氣款'),
        '貝貝團購好友限定優惠',
        2,
        '組合內容：原味雞霸 ×3 片、豬耳朵片 30g ×1 份',
      )?.contentsLabel,
      '原味雞霸 ×6 片、豬耳朵片 30g ×2 份',
    );
  });
});
