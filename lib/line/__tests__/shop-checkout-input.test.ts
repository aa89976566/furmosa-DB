import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkoutConversationIntent,
  looksLikeCheckoutField,
  readCheckoutContact,
  readCheckout711Details,
  readCheckoutName,
  readCheckoutPhone,
  readCheckoutStore,
} from '../shop-checkout-input.ts';

test('結帳期間先辨識物流提問、暫停與人工客服', () => {
  for (const [text, expected] of [
    ['今天訂大概什麼時候會到', 'delivery'],
    ['我再逛逛', 'pause'],
    ['好的，我逛官網', 'pause'],
    ['請客服協助', 'support'],
    ['繼續結帳', 'resume'],
    ['好的', 'ack'],
  ]) {
    assert.equal(checkoutConversationIntent(text), expected);
    assert.equal(readCheckoutName(text), null);
  }
  assert.equal(readCheckoutName('請問運費多少'), null);
  assert.equal(readCheckoutName('歐陽小明'), '歐陽小明');
  assert.equal(readCheckoutName("Anne-Marie O'Neil"), "Anne-Marie O'Neil");
});

test('接受同一則訊息裡的姓名及手機，並保留前導零', () => {
  for (const text of ['陳小安\n0900-000-000', '陳小安，手機：０９００００００００', '陳小安 0900000000']) {
    assert.deepEqual(readCheckoutContact(text), { name: '陳小安', phone: '0900000000' });
  }
  assert.equal(readCheckoutPhone('+886 900-000-000'), '0900000000');
  assert.equal(readCheckoutContact('好的，0900000000'), null);
  assert.equal(readCheckoutPhone('09000000001'), null);
});

test('門市缺店號時不解析為完整門市，店號保留前導零', () => {
  assert.equal(readCheckoutStore('示範門市'), null);
  assert.equal(readCheckoutStore('示範門市 新北市土城區範例街'), null);
  assert.deepEqual(readCheckoutStore('示範門市（店號：００１２３４）'), { name: '示範門市', id: '001234' });
});

test('區分疑似欄位輸入與一般聊天', () => {
  assert.equal(looksLikeCheckoutField('ASK_DESTINATION', '示範門市在土城'), true);
  assert.equal(looksLikeCheckoutField('ASK_DESTINATION', '我想先跟你們聊一下'), false);
  assert.equal(looksLikeCheckoutField('ASK_PHONE', '090000000'), true);
  assert.equal(looksLikeCheckoutField('ASK_PHONE', '可以先問嗎'), false);
  assert.equal(readCheckoutName('我想先跟你們聊一下'), null);
});

test('reads the four labeled pickup fields and preserves a leading zero in the store number', () => {
  const form = '收件人：王小明\n手機：０９１２３４５６７８\n7-ELEVEN 門市名稱：示範\n7-ELEVEN 門市店號：001234';
  assert.deepEqual(readCheckout711Details(form), {
    recipientName: '王小明', phone: '0912345678', addressOrStore: '示範門市', storeId: '001234',
  });
  assert.equal(readCheckout711Details(form.replace('001234', '12345')), null);
  assert.equal(readCheckout711Details(form.replace('０９１２３４５６７８', '0222222222')), null);
});
