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

  assert.match(action, /appendFinancialEventTx\(tx/);
  assert.match(action, /order\.source === 'line'/);
  assert.match(action, /next === 'paid'/);
  assert.match(action, /sourceKind: 'line_shop'/);
  assert.match(action, /eventType: 'payment_confirmed'/);
  assert.match(action, /idempotencyKey: `line_shop:\$\{order\.id\}:payment_confirmed`/);
  assert.match(action, /amountTwd: order\.total/);
  assert.match(action, /const paymentConfirmedAt = new Date\(\)/);
  assert.match(action, /planLineShopPaymentHandoff\(order, next, paymentConfirmedAt\)/);
  assert.match(action, /occurredAt: paymentConfirmedAt/);
});
