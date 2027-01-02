import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(
  new URL('../../../app/(main)/orders/actions.ts', import.meta.url),
  'utf8',
);

test('HQ LINE payment confirmation appends its immutable event inside the transaction', () => {
  const start = source.indexOf('export async function updateOrderPaymentStatus');
  const end = source.indexOf('export async function updateOrderShippingFeeType', start);
  const action = source.slice(start, end);

  assert.match(action, /SELECT id FROM "Order" WHERE id = \$\{orderId\} FOR UPDATE/);
  assert.ok(
    action.indexOf('FOR UPDATE') < action.indexOf('tx.order.findUnique'),
    'Order row must be locked before reading paymentStatus and paidAt',
  );
  assert.match(action, /appendFinancialEventTx\(tx/);
  assert.match(action, /sourceKind: 'line_shop'/);
  assert.match(action, /eventType: 'payment_confirmed'/);
  assert.match(action, /idempotencyKey: `line_shop:\$\{order\.id\}:payment_confirmed`/);
  assert.match(action, /amountTwd: order\.total/);
  assert.match(action, /const paymentConfirmedAt = new Date\(\)/);
  assert.match(action, /planLineShopPaymentHandoff\(order, next, paymentConfirmedAt\)/);
  assert.match(action, /occurredAt: financialPlan\.occurredAt/);
  assert.match(action, /const actor = await assertLegacyOrderActionAllowed\(orderId\)/);
  assert.match(action, /actorId: actor\.userId/);
  assert.match(action, /eventType: 'reversal'/);
  assert.match(action, /reversesEventId: originalPaymentEvent\.id/);
  assert.match(action, /maxWait: 10_000, timeout: 30_000/);
});


test('Lambwolf release locks and validates receipt before shipment without financial writes', () => {
  const start = source.indexOf('export async function releaseLambwolfPreorderShipment');
  const end = source.indexOf('export async function approveOrderForShipment', start);
  const action = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(action, /FOR UPDATE/);
  assert.match(action, /hq_lw_assert_order_stock/);
  assert.ok(action.indexOf('FOR UPDATE') < action.indexOf('hq_lw_assert_order_stock'));
  assert.ok(action.indexOf('hq_lw_assert_order_stock') < action.indexOf('tx.shipment.create'));
  assert.doesNotMatch(action, /appendFinancialEventTx|paymentStatus:\s*'paid'/);
});
