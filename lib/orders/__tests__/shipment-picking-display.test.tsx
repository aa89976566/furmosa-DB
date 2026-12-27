import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shipmentGiftPacking, limitedDoublePack, pickingQuantity, limitedPickingTotal } from '@/lib/shipment-picking-display';
import { ShipmentPickingSheet } from '@/components/shipments/shipment-picking-sheet';

const chicken = { sku: 'FUR-0562', productName: '嚎大大雞霸｜雞肉原味 雙片裝 50g・限量', unit: 'g', weightGrams: 50, quantity: 4 };
const beef = { sku: 'FUR-0563', productName: '嚎大大雞霸｜牛肉紫薯 雙片裝 50g・限量', unit: 'g', weightGrams: 50, quantity: 4 };

test('限量雙片裝按包備貨，兩個 SKU 各四包共十六片', () => {
  assert.equal(pickingQuantity(chicken), '4 包');
  assert.equal(pickingQuantity(beef), '4 包');
  assert.deepEqual(limitedPickingTotal([chicken, beef]), { packs: 8, pieces: 16 });
  assert.deepEqual(limitedDoublePack({ ...chicken, sku: 'FUR-0564', productName: '雞霸 羊肉蘋果 兩片裝 限量' }), { packs: 4, pieces: 8 });
});

test('一般重量、舊款、錯誤口味或未知規格不被強制改為包', () => {
  const legacy = { ...chicken, sku: 'FUR-0002' };
  assert.equal(pickingQuantity(legacy), '4 g');
  assert.equal(limitedDoublePack({ ...chicken, sku: 'FUR-0563' }), null);
  assert.equal(limitedDoublePack({ ...chicken, weightGrams: 100 }), null);
  assert.equal(limitedDoublePack({ ...chicken, productName: '雞霸 雞肉原味 整片 限量' }), null);
  assert.equal(limitedPickingTotal([chicken, legacy]), null);
});

test('與正式 PrintRecord 共用的列印內容標示 SKU 及包數，不顯示換算片數', () => {
  const html = renderToStaticMarkup(<ShipmentPickingSheet label="合成訂單" shipmentNumber="TEST-PICK" items={[chicken, beef]} />);
  for (const expected of ['FUR-0562', 'FUR-0563', '限量雙片裝 · 4 包', '備貨合計：8 包']) assert.ok(html.includes(expected), expected);
  assert.equal((html.match(/限量雙片裝 · 4 包/g) ?? []).length, 2);
  assert.ok(!html.includes('4 g'));
  assert.doesNotMatch(html, /共\s*\d+\s*片|\d+\s*片／包|包／\s*\d+\s*片/);
});

test('揀貨預覽與列印使用買家免運標示，不把到付或未知運費顯示為免運', () => {
  const render = (shippingFeeLabel?: string | null) => renderToStaticMarkup(
    <ShipmentPickingSheet label="合成訂單" shipmentNumber="TEST-PICK" shippingFeeLabel={shippingFeeLabel} items={[chicken, beef]} />,
  );
  for (const label of ['免運', '包郵']) assert.ok(render(label).includes('買家運費：免運（NT$0）'));
  assert.ok(render('運費貨到付').includes('運費貨到付'));
  assert.ok(!render('運費貨到付').includes('免運'));
  assert.ok(!render(null).includes('免運'));
});

const line = {
  productId: 'original', variantKey: 'pack50', sku: 'CK-05', productName: '雞霸',
  unit: 'g', weightGrams: 50, quantity: 1,
};
const gift = { ...line, isGift: true };

test('LINE 贈品使用保存的實際重量與包數，側欄和列印不會將件數當克數', () => {
  for (const [grams, unit] of [[50, 'g'], [15, '克'], [7, '公克'], [30, 'G']] as const) {
    const item = { ...line, unit, weightGrams: grams };
    const giftPacking = shipmentGiftPacking(item, [{ ...item, isGift: true }]);
    assert.equal(giftPacking, `${grams}g × 1 包`);
    const display = { ...item, giftPacking };
    assert.equal(pickingQuantity(display), giftPacking);
    const html = renderToStaticMarkup(<ShipmentPickingSheet label="合成訂單" shipmentNumber="TEST-GIFT" items={[display]} />);
    assert.ok(html.includes(`${grams}g × 1 包`));
    assert.ok(html.includes('贈品'));
    assert.doesNotMatch(html, /\b1\s+g\b/);
  }
});

test('精確對照同單的商品、規格與重量，保留付費品、非克重品及舊單', () => {
  const sold = { ...gift, isGift: false, unit: '包' };
  assert.equal(shipmentGiftPacking(line, [sold, gift]), '50g × 1 包');
  assert.equal(shipmentGiftPacking(sold, [sold, gift]), null);
  assert.equal(shipmentGiftPacking(line, undefined), null);
  for (const other of [{ productId: 'other' }, { variantKey: 'other' }, { sku: 'other' },
    { quantity: 2 }, { weightGrams: 10 }, { isGift: false }]) {
    assert.equal(shipmentGiftPacking(line, [{ ...gift, ...other }]), null);
  }
  for (const unit of ['支', '罐', '件', '條', '片']) {
    const item = { ...gift, unit };
    assert.equal(shipmentGiftPacking(item, [item]), null);
    assert.equal(pickingQuantity(item), `1 ${unit}`);
  }
  assert.equal(shipmentGiftPacking(line, [gift, { ...gift, isGift: false }]), null);
  const old = { ...gift, variantKey: null, quantity: 2, weightGrams: 20 };
  assert.equal(shipmentGiftPacking(old, [old]), '20g × 2 包');
  for (const weightGrams of [null, 0, -1]) {
    const unknown = { ...gift, weightGrams };
    assert.equal(shipmentGiftPacking(unknown, [unknown]), '重量待核對');
  }
});
