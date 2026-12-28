import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTaipeiOrderTime } from '@/lib/orders/order-list-display';

test('order time uses identical plain ASCII separators on server and browser', () => {
  const formatted = formatTaipeiOrderTime(new Date('2026-11-11T18:48:00.000Z'));
  assert.equal(formatted, '2026/11/12 02:48');
  assert.doesNotMatch(formatted, /[\u00a0\u2009]/);
});
