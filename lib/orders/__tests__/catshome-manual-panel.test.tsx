import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ShopifyIntakePanel } from '@/components/orders/shopify-intake-panel';

test('direct mixed source checklist displays blocking guidance even before the stored review flag is set', () => {
  const snapshot = { schemaVersion: 1, order: { financial_status: 'paid',
    shipping_address: { address1: 'SYNTHETIC_ORDER_ADDRESS_NOT_GROUP_ADDRESS' },
    line_items: [
      { id: '101', variant_id: '68622234321273', quantity: 1 },
      { id: '102', variant_id: '12345', title: '一般商品', quantity: 2 },
    ],
  } };
  const html = renderToStaticMarkup(<ShopifyIntakePanel snapshot={snapshot} status="READY" issues={[]} />);
  for (const label of ['需要處理', '廠商直寄待分流｜來源品項核對', '3包（6L×3）', '其他來源品項｜配送另行核對', '一般商品', '非揀貨單', '逐組核對']) {
    assert.ok(html.includes(label), label);
  }
  assert.doesNotMatch(html, /可以建立出貨單|來源資料無阻擋項目|SYNTHETIC_ORDER_ADDRESS_NOT_GROUP_ADDRESS|<button/);
});

test('ordinary order retains its source status; a legacy direct flag never invents line identity', () => {
  const snapshot = { schemaVersion: 1, order: { line_items: [{ id: '101', variant_id: '12345', title: '一般商品', quantity: 1 }] } };
  const ordinary = renderToStaticMarkup(<ShopifyIntakePanel snapshot={snapshot} status="READY" issues={[]} />);
  assert.match(ordinary, /可以建立出貨單/);
  assert.doesNotMatch(ordinary, /廠商直寄待分流/);
  const legacy = renderToStaticMarkup(<ShopifyIntakePanel snapshot={null} status="REVIEW" issues={[{ code: 'VENDOR_DIRECT_REVIEW_REQUIRED', severity: 'blocking', message: '待核對' }]} />);
  assert.match(legacy, /來源缺少可識別的貓砂規格/);
  assert.doesNotMatch(legacy, /可以建立出貨單|來源資料無阻擋項目/);
});
