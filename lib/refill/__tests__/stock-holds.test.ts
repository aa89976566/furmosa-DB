import assert from 'node:assert/strict';
import test from 'node:test';
import { holdsRefillStock, REFILL_DRAFT_WINDOW_MS } from '@/lib/refill/stock-holds';

const now = new Date('2026-01-03T00:00:00Z');
const old = new Date(now.getTime() - REFILL_DRAFT_WINDOW_MS);
const draft = { status: 'draft', createdAt: old, payments: [], paidAt: null };
test('草稿保留時間到期不再占用，重查與重送終止狀態不增加庫存', () => {
  assert.equal(holdsRefillStock({ ...draft, createdAt: new Date(+old + 1) }, now), true);
  assert.equal(holdsRefillStock(draft, now), false);
  for (const status of ['cancelled', 'expired', 'payment_failed']) {
    for (let i = 0; i < 2; i++) {
      assert.equal(holdsRefillStock({ ...draft, status, createdAt: now }, now), false);
    }
  }
});
test('未決、待交付與補差額都保留一罐，實際交付後才結束保留', () => {
  for (const status of ['payment_pending', 'paid_waiting_return', 'old_container_verified', 'awaiting_extra_payment']) {
    assert.equal(holdsRefillStock({ ...draft, status }, now), true);
  }
  const paid = { ...draft, paidAt: old, payments: [{ status: 'paid' }, { status: 'duplicate_paid' }] };
  assert.equal(holdsRefillStock(paid, now), true);
  assert.equal(holdsRefillStock({ ...paid, status: 'completed' }, now), false);
  const failed = { ...draft, status: 'payment_failed' };
  const failedWith = (RtnCode: string) => ({
    ...failed, payments: [{ status: 'failed', callbackPayload: { RtnCode } }],
  });
  assert.equal(holdsRefillStock(failedWith('10300066'), now), true);
  assert.equal(holdsRefillStock(failedWith('0'), now), false);
});
