import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemberPreorder } from '@/lib/refill/member-preorders';
import { refillOrderCard } from '../refill-order-card';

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
