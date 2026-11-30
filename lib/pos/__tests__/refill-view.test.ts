import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  customerInitial,
  formatRefillOrderNo,
  parseRefillLookupQuery,
  refillListHint,
  refillPickupView,
  refillStaffView,
  selectRefillDeliveryItem,
} from '@/lib/pos/refill-view';
import { mapRefillStaffError } from '@/lib/pos/refill-staff-errors';

describe('POS preorder delivery selection', () => {
  it('uses the original flavour and one jar even when a previous order selected another item', () => {
    assert.deepEqual(selectRefillDeliveryItem('duck', { flavourId: 'chicken', quantity: 3 }), {
      flavourId: 'duck', quantity: 1,
    });
  });

  it('keeps the staff selection for orders without a preorder flavour', () => {
    const selection = { flavourId: 'chicken', quantity: 2 };
    assert.deepEqual(selectRefillDeliveryItem(null, selection), selection);
  });
});

describe('refill lookup parse', () => {
  it('normalizes spaces and dashes, then detects 8-digit serials', () => {
    assert.deepEqual(parseRefillLookupQuery('  3812 4491  '), {
      kind: 'serial',
      value: '38124491',
    });
    assert.equal(parseRefillLookupQuery('FRM-A3812').kind, 'unknown');
  });

  it('parses display order numbers and raw ids', () => {
    const display = parseRefillLookupQuery('rfp-240428-0012');
    assert.equal(display.kind, 'display');
    if (display.kind === 'display') {
      assert.equal(display.yymmdd, '240428');
      assert.equal(display.suffix, '0012');
    }
    const id = parseRefillLookupQuery('clxyzabcdefghijklmnopqrst');
    assert.equal(id.kind, 'id');
  });

  it('preserves a display order number when it contains exactly eight digits', () => {
    const formatted = formatRefillOrderNo('order-a1b2', new Date(2026, 10, 30));
    assert.deepEqual(parseRefillLookupQuery(formatted), {
      kind: 'display',
      value: '#RFP-261130-A1B2',
      yymmdd: '261130',
      suffix: 'A1B2',
    });
  });
});

describe('refill staff view', () => {
  it('shows the original amount while the top-up is due and allows pickup without a jar after payment', () => {
    const original = { id: 'order1xyz', orderType: 'exchange', paid: true };
    const pending = refillPickupView({
      ...original,
      status: 'awaiting_extra_payment',
      deliveryMode: 'exchange',
      totalAmount: 99,
    });
    assert.equal(pending.priceLabel, '已付 NT$99・待補 NT$30');
    assert.equal(refillListHint(pending), '待補差額');
    assert.equal(pending.pickupHint, '補款確認後才能交付。');
    assert.equal(pending.canFulfill, false);

    const paid = refillPickupView({
      ...original,
      status: 'paid_waiting_return',
      deliveryMode: 'first',
      extraAmount: 30,
      totalAmount: 129,
    });
    assert.equal(paid.priceLabel, '已補差額・共付 NT$129');
    assert.match(paid.pickupHint, /不需收空罐/);
    assert.equal(paid.skipOldJar, true);
    assert.equal(paid.canFulfill, true);
  });

  it('keeps unpaid orders out of fulfillment', () => {
    const unpaid = refillStaffView({
      id: 'abc12345',
      status: 'payment_pending',
      paid: false,
      deliveryMode: 'exchange',
      createdAt: '2024-04-28T02:00:00.000Z',
    });
    assert.equal(unpaid.paymentLabel, '尚未付款');
    assert.equal(unpaid.canFulfill, false);
    assert.equal(unpaid.unpaidBlock, true);
    assert.match(unpaid.orderNo, /^#RFP-/);
  });

  it('labels exchange vs extra-paid first path', () => {
    const waiting = refillStaffView({
      id: 'order1xyz',
      status: 'paid_waiting_return',
      paid: true,
      deliveryMode: 'exchange',
    });
    assert.equal(waiting.paymentLabel, '已付款');
    assert.equal(waiting.progressLabel, '待帶空罐');
    assert.equal(waiting.skipOldJar, false);

    const verified = refillStaffView({
      id: 'order1xyz',
      status: 'old_container_verified',
      paid: true,
      deliveryMode: 'exchange',
    });
    assert.equal(verified.progressLabel, '等待交付');

    const extra = refillStaffView({
      id: 'order1xyz',
      status: 'paid_waiting_return',
      paid: true,
      deliveryMode: 'first',
      extraAmount: 30,
    });
    assert.equal(extra.paymentLabel, '已補差額');
    assert.equal(extra.skipOldJar, true);
    assert.equal(extra.progressLabel, '等待交付');
  });

  it('formats a stable display number from id + date', () => {
    assert.equal(
      formatRefillOrderNo('cuidxxxx0012', new Date(2024, 3, 28)),
      '#RFP-240428-0012',
    );
  });

  it('uses a short unpaid hint in the waiting list', () => {
    const unpaid = refillStaffView({
      id: 'abc12345',
      status: 'payment_pending',
      paid: false,
      deliveryMode: 'exchange',
    });
    assert.equal(refillListHint(unpaid), '尚未完成付款');
    assert.equal(customerInitial('王小姐'), '王');
  });
});

describe('refill staff errors', () => {
  it('hides technical codes and other-store internals', () => {
    assert.equal(
      mapRefillStaffError({ code: 'WRONG_STORE', error: '這筆訂單只能在中和店領取。' }),
      '這筆換罐不是在本店領取',
    );
    assert.equal(
      mapRefillStaffError({ code: 'NO_OPEN_ORDER', error: '找不到' }, 'lookup'),
      '找不到這個罐子的換罐資料',
    );
    assert.equal(
      mapRefillStaffError({ code: 'SERIAL_NOT_OWNED', error: '這個序號不屬於這位會員。' }, 'old'),
      '這個罐子不能用於這筆換罐',
    );
    assert.equal(
      mapRefillStaffError({ code: 'SERIAL_USED', error: '這個序號已經使用過。' }, 'new'),
      '這個新罐目前不能交付',
    );
    assert.equal(
      mapRefillStaffError({ error: 'P2002 Prisma Unauthorized' }, 'complete'),
      '這筆換罐目前不能完成，請重新整理後再試一次',
    );
  });
});
