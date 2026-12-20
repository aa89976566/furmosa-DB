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
  const hq = source.slice(start, end);
  const action = readFileSync(new URL('../apply-order-payment.ts', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../../line/shop-card-payment-service.ts', import.meta.url), 'utf8');
  assert.match(hq, /await prisma\.\$transaction\(async tx => \{\s+await applyOrderPaymentTx\(tx, orderId, next, \{ kind: 'hq', userId: actor\.userId \}\)/);
  assert.match(card, /await applyOrderPaymentTx\(tx, payment\.orderId, 'paid', \{\s+kind: 'ecpay'/);
  assert.match(action, /await guardLegacyOrderTx\(tx, orderId\)/);
  assert.match(action, /await tx\.shipment\.create/);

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
  assert.match(action, /const paymentConfirmedAt = actor\.kind === 'hq' \? new Date\(\) : actor\.paidAt/);
  assert.match(action, /planLineShopPaymentHandoff\(order, next, paymentConfirmedAt\)/);
  assert.match(action, /occurredAt: financialPlan\.occurredAt/);
  assert.match(hq, /const actor = await assertLegacyOrderActionAllowed\(orderId\)/);
  assert.match(action, /actorId: actor\.kind === 'hq' \? actor\.userId : null/);
  assert.match(action, /actorId: actor\.userId/);
  assert.match(action, /eventType: 'reversal'/);
  assert.match(action, /reversesEventId: originalPaymentEvent\.id/);
  assert.match(hq, /maxWait: 10_000, timeout: 30_000/);
});
