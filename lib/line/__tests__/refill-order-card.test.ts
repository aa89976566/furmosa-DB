import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemberPreorder } from '@/lib/refill/member-preorders';
import { refillOrderCard, refillReceiptCard } from '../refill-order-card';

const order: MemberPreorder = {
  id: 'preview-order-2xy9', status: 'completed', statusLabel: '已領取', orderType: 'exchange',
  totalAmount: 99, createdAt: '2025-12-31T16:01:00Z', storeName: '測試店',
  flavourName: '菜菜雞', deliveredFlavourName: '棒棒牛',
  merchantId: 'private-store-id', requestedFlavourId: 'private-flavour-id',
};
const detailUrl = `https://example.test/liff/refill?orderId=${order.id}`;

test('one read-only bubble shows delivered flavour, Taipei date and only the order suffix', () => {
  const message = refillOrderCard(order, detailUrl);
  assert.equal(message.type, 'flex');
  assert.equal(message.contents.type, 'bubble');
  assert.equal(message.altText, '棒棒牛｜已領取');
  const texts: string[] = [];
  const actions: unknown[] = [];
  const visible = JSON.stringify(message, (key, value) => {
    if (key === 'text') texts.push(value);
    if (key === 'action') actions.push(value);
    return key === 'uri' ? undefined : value;
  });
  assert.deepEqual(texts, ['已領取', '棒棒牛', 'NT$99', '測試店', '訂單末四碼 2xy9 ・ 2026/01/01']);
  assert.deepEqual(actions, [{ type: 'uri', label: '查看詳情', uri: detailUrl }]);
  assert.doesNotMatch(visible, /preview-order|private-|菜菜雞|completed|exchange/);
});

test('uses the requested flavour and server status without suggesting payment', () => {
  const message = refillOrderCard({
    ...order, status: 'draft', statusLabel: '付款確認中', totalAmount: 129,
    deliveredFlavourName: undefined, createdAt: '2025-12-31T15:59:00Z',
  }, detailUrl);
  assert.equal(message.type, 'flex');
  assert.equal(message.altText, '菜菜雞｜付款確認中');
  assert.match(JSON.stringify(message.contents), /菜菜雞.*NT\$129.*2025\/12\/31/);
  assert.doesNotMatch(JSON.stringify(message), /棒棒牛|前往付款|重新付款|postback/);
});

test('missing flavour data never renders a blank label or an invented product', () => {
  const message = refillOrderCard({ ...order, deliveredFlavourName: ' ', flavourName: null }, detailUrl);
  assert.equal(message.type, 'flex');
  assert.equal(message.altText, '口味未指定｜已領取');
  assert.match(JSON.stringify(message.contents), /口味未指定/);
});

const pickup = {
  completedAt: new Date('2026-01-03T02:25:00Z'), paidAt: new Date('2025-12-31T16:01:00Z'),
  deliveryMode: 'exchange', deliveredQuantity: 2, deliveredFlavour: { name: '棒棒牛' },
};

function inspect(message: ReturnType<typeof refillOrderCard>) {
  assert.equal(message.type, 'flex');
  const texts: string[] = [];
  const actions: unknown[] = [];
  const visible = JSON.stringify(message, (key, value) => {
    if (key === 'text') texts.push(value);
    if (key === 'action') { actions.push(value); return undefined; }
    return value;
  });
  assert.doesNotMatch(visible, /private-|preview-order|序號/);
  return { actions, texts };
}

test('only opted-in collected summaries use the full ID in one native button', () => {
  assert.deepEqual(inspect(refillOrderCard(order, detailUrl, true)).actions, [
    { type: 'postback', label: '查看詳情', displayText:'查看換罐明細 · 2xy9', data: 'jd=fm_refill_orders&receipt=' + order.id },
  ]);
  const pending = { ...order, status: 'paid_waiting_return', statusLabel: '已付款，待領取' };
  assert.deepEqual(refillOrderCard(pending, detailUrl, true), refillOrderCard(pending, detailUrl));
  assert.deepEqual(refillReceiptCard(pending, pickup, detailUrl), refillOrderCard(pending, detailUrl));
});

test('receipt distinguishes ordered and collected items, shows Taipei dates and links to the original once', () => {
  const card = refillReceiptCard(order, pickup, detailUrl);
  assert.equal(card.type, 'flex');
  assert.equal(card.altText, '已領取｜換罐明細');
  const { texts, actions } = inspect(card);
  assert.deepEqual(texts.map(text => text.replace(/\s+/g, ' ')), [
    '已領取', '換罐明細 · 續罐', 'NT$99', '預購口味', '菜菜雞', '實際領取', '棒棒牛 × 2 罐',
    '取貨店家', '測試店', '付款時間', '2026/01/01 00:01', '領取時間', '2026/01/03 10:25', '訂單末四碼', '2xy9',
  ]);
  assert.deepEqual(actions, [{ type: 'uri', label: '開啟原單頁', uri: detailUrl }]);
});

test('a first jar with missing delivery details never invents a flavour, quantity or collection time', () => {
  const { texts } = inspect(refillReceiptCard({ ...order, orderType: 'first', totalAmount: 129, deliveredFlavourName: undefined },
    { ...pickup, deliveryMode: 'first', completedAt: null, deliveredQuantity: null, deliveredFlavour: null }, detailUrl));
  assert.match(texts.join(' '), /首罐.*NT\$129.*預購口味 菜菜雞/);
  assert.doesNotMatch(texts.join(' '), /續罐|領取時間|實際領取|×|棒棒牛/);
});
