import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRefillPagePath, isRefillLineLoginExpired, selectRefillOrderToResume } from '@/lib/refill/liff-navigation';

test('LINE reconnect links preserve the original order and checkout context', () => {
  const path = buildRefillPagePath({ storeId: 'store-a', orderId: 'order&paid=0', paidHint: true });
  const url = new URL(path, 'https://app.invalid');
  assert.equal(url.pathname, '/liff/refill');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    storeId: 'store-a', orderId: 'order&paid=0', paid: '1',
  });
  assert.equal(buildRefillPagePath({ storeId: null, orderId: 'order-1', paidHint: false }),
    '/liff/refill?orderId=order-1');
  assert.equal(buildRefillPagePath({ storeId: null, orderId: null, paidHint: false }), '/liff/refill');
});

test('only explicit session expiry requests LINE reconnection', () => {
  assert.equal(isRefillLineLoginExpired(401, 'LINE_TOKEN_EXPIRED'), true);
  assert.equal(isRefillLineLoginExpired(401, 'NOT_LOGGED_IN'), false);
  assert.equal(isRefillLineLoginExpired(404, 'NOT_REGISTERED'), false);
  assert.equal(isRefillLineLoginExpired(500, 'LINE_TOKEN_EXPIRED'), false);
  assert.equal(isRefillLineLoginExpired(500, undefined), false);
});

test('the LINE entry gives paid orders priority and resumes eligible standalone checkouts', () => {
  const draft = { status: 'draft', appointmentId: null };
  const pending = { status: 'payment_pending', appointmentId: null };
  const legacy = { status: 'draft', appointmentId: 'booking-1' };
  const verified = { status: 'old_container_verified', appointmentId: 'booking-1' };
  const topup = { status: 'awaiting_extra_payment', appointmentId: null };
  assert.equal(selectRefillOrderToResume([draft, verified, topup], true), topup);
  assert.equal(selectRefillOrderToResume([draft, verified], true), verified);
  assert.equal(selectRefillOrderToResume([legacy, draft, pending], true), pending);
  assert.equal(selectRefillOrderToResume([legacy, pending], false), undefined);
});
