import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const clientSource = readFileSync(
  new URL('../../../app/liff/refill/refill-client.tsx', import.meta.url),
  'utf8',
);
const orderRouteSource = readFileSync(
  new URL('../../../app/api/refill/orders/route.ts', import.meta.url),
  'utf8',
);
const schemaSource = readFileSync(
  new URL('../../../prisma/schema.prisma', import.meta.url),
  'utf8',
);
const posDetailSource = readFileSync(
  new URL('../../../app/pos/refill/[id]/page.tsx', import.meta.url),
  'utf8',
);
const refillServiceSource = readFileSync(new URL('../service.ts', import.meta.url), 'utf8');

describe('LINE 換罐預購流程契約', () => {
  it('以會員綁定店家與換罐品項預購，不再要求美容預約', () => {
    assert.doesNotMatch(clientSource, /美容預約|appointmentId|selectedBooking|bookings/);
    assert.match(clientSource, /flavours/);
    assert.match(clientSource, /selectedFlavourId/);
    assert.match(clientSource, /requestedFlavourId/);
    assert.match(clientSource, /綁定店家/);
  });

  it('以本店庫存限制可選口味，送出時缺貨可回到口味選擇', () => {
    assert.match(clientSource, /disabled=\{!flavour\.available\}/);
    assert.match(clientSource, /本店暫無庫存/);
    assert.match(clientSource, /created\.code === 'FLAVOUR_OUT_OF_STOCK'[\s\S]*?await loadEligibility\(\)[\s\S]*?setStep\('pick'\)/);
    assert.match(refillServiceSource, /available: availableFlavourIds\.has\(flavour\.id\)/);
    const holds = readFileSync(new URL('../stock-holds.ts', import.meta.url), 'utf8');
    const payment = readFileSync(new URL('../payment.ts', import.meta.url), 'utf8');
    assert.match(refillServiceSource, /row\.quantity > \(holds\.get/);
    assert.match(refillServiceSource, /await assertRefillStockAvailable\(tx, merchantId, flavour\.id\)[\s\S]*?tx\.refillOrder\.create/);
    assert.match(holds, /'FLAVOUR_OUT_OF_STOCK'[\s\S]*?s\.is_available AND s\.quantity > 0 AND f\.is_active[\s\S]*?FOR UPDATE OF s[\s\S]*?stock\.quantity <= held/);
    assert.match(payment, /await assertRefillStockAvailable\(tx, order\.merchantId, order\.requestedFlavourId, order\.id\)[\s\S]*?tx\.paymentOrder\.create/);
  });

  it('已註冊但缺店家時導向補店流程，完成後回到預購', () => {
    assert.match(clientSource, /data\.code === 'STORE_NOT_BOUND'/);
    assert.match(clientSource, /setStep\('store'\)/);
    assert.match(clientSource, /補上合作店家/);
    assert.match(clientSource, /\/liff\/register\?return=/);
    assert.doesNotMatch(clientSource, /請聯絡匠寵協助設定/);
  });

  it('建立訂單必須提交預購品項，而不是美容預約', () => {
    assert.match(orderRouteSource, /requestedFlavourId/);
    assert.match(orderRouteSource, /requestedOrderType/);
    assert.doesNotMatch(orderRouteSource, /請選擇美容預約/);
  });

  it('先讓客人選首罐或換罐，選擇後才顯示對應價格', () => {
    assert.match(clientSource, /selectedOrderType/);
    assert.match(clientSource, /第一次買罐/);
    assert.match(clientSource, /我要換罐/);
    assert.match(clientSource, /requestedOrderType/);
    assert.match(clientSource, /selectedOrderType === 'exchange' \? 99 : 129/);
  });

  it('付款與集點說明清楚分開：綠界付款，輸入新罐 8 位序號才加點', () => {
    assert.match(clientSource, /前往綠界付款/);
    assert.match(clientSource, /pay\.amount !== activeOrder\.totalAmount/);
    assert.match(clientSource, /輸入新罐的 8 位序號/);
    assert.doesNotMatch(clientSource, /完成到店換罐累積 1 點/);
  });

  it('訂單保留預購品項且相容既有美容預約資料', () => {
    assert.match(schemaSource, /requestedFlavourId\s+String\?/);
    assert.match(schemaSource, /appointmentId\s+String\?/);
  });

  it('POS 在交付前就能看見客人預購的品項', () => {
    assert.match(posDetailSource, /預購品項/);
    assert.match(posDetailSource, /requestedItem/);
  });

  it('返回預購頁會接回既有未付款訂單，而不是讓客人誤付另一個品項', () => {
    assert.match(clientSource, /type Step = .*'resume'/);
    assert.match(clientSource, /open\.length > 1[\s\S]*?setStep\('orders'\)[\s\S]*?open\.length === 1[\s\S]*?setLookup/);
    assert.match(clientSource, /setStep\('resume'\)/);
    assert.match(clientSource, /繼續前往綠界付款/);
    assert.match(clientSource, /goToPayment\(order\)/);
    assert.match(clientSource, /if \(!activeOrder\)/);
    assert.match(clientSource, /取消這筆並重新選擇/);
    assert.match(clientSource, /\/cancel/);
  });

  it('付款失敗的舊訂單也會回到可安全重試或取消的入口', () => {
    assert.match(refillServiceSource, /'payment_failed'/);
    assert.match(clientSource, /payment_failed/);
  });
});
