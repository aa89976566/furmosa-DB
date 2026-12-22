import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { after, beforeEach, test, type TestContext } from 'node:test';
import { RefillError } from '../errors';

// Use the real route, environment gate, ownership check and serializer.
// Only the synthetic customer, database, points and payment boundaries are substituted.
const load = createRequire(import.meta.url);
function stub(name: string, value: unknown) {
  const path = load.resolve(name);
  const original = load.cache[path];
  const replacement = new Module(path);
  replacement.exports = value;
  replacement.loaded = true;
  load.cache[path] = replacement;
  after(() => { if (original) load.cache[path] = original; else delete load.cache[path]; });
}
const preview = {
  NODE_ENV: 'test' as const, APP_ENV: 'preview', VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'codex/rf1216', LINE_LIFF_ID_REFILL: '2011004252-lFGArUGj',
};
const env = process.env;
const calls: string[] = [];
const fixture = {
  id: 'my-order', customerId: 'owner', status: 'completed', paidAt: new Date(), completedAt: new Date(),
  orderType: 'first', deliveryMode: 'first', totalAmount: 129, baseAmount: 129, extraAmount: 0,
  merchant: { id: 'store', name: '測試店', merchantId: 'test-store' }, merchantId: 'store',
  requestedFlavour: { id: 'chicken', name: '菜菜雞', weightGrams: 50 },
  appointment: null, oldContainerSerial: 'private-old', newContainerSerial: 'private-new',
  payments: [{ status: 'paid', purpose: 'refill', amount: 129, callbackPayload: 'private-callback' }],
};
let order: Record<string, unknown> | null;
const db = { refillOrder: {
  findUnique: async ({ where }: { where: { id: string } }) => {
    calls.push('read:' + where.id);
    return where.id === fixture.id ? order : null;
  },
} };
stub('@/lib/prisma', { prisma: db });
stub('@/lib/refill/auth-customer', {
  requireRefillCustomer: async (idToken: string) => {
    calls.push('auth');
    if (idToken !== 'valid') throw new RefillError('請重新登入', 'NOT_LOGGED_IN', 401);
    return { customerId: 'owner' };
  },
});
stub('@/lib/refill/payment-reconciliation', {
  claimAndReconcileRefillPayment: () => { calls.push('reconcile'); throw Error('unexpected payment query'); },
});
stub('@/lib/refill/pickup-points', {
  ...load('@/lib/refill/pickup-points'),
  pickupPointStatus: async (receipt: typeof fixture, owner: string) => {
    calls.push('points:' + owner);
    assert.equal(receipt.newContainerSerial, fixture.newContainerSerial);
    return receipt.status === 'completed' ? 'credited' : undefined;
  },
});
stub('@/lib/jar-exchange/store-points', {
  getStorePointsBalance: async (client: unknown, owner: string, merchant: string) => {
    assert.equal(client, db);
    calls.push('balance:' + owner + ':' + merchant);
    return 0;
  },
});
const route = load('../../../app/api/refill/orders/[id]/route') as typeof import('../../../app/api/refill/orders/[id]/route');
beforeEach(context => {
  const t = context as TestContext;
  calls.length = 0;
  order = fixture;
  process.env = { ...preview };
  const network = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected network'); });
  t.after(() => {
    assert.equal(network.mock.callCount(), 0);
    assert.ok(!calls.includes('reconcile'));
  });
});
after(() => { process.env = env; });

const endpoint = 'https://test.invalid/api/refill/orders/';
const head = (id = 'preview-warm') => route.HEAD(new Request(endpoint + id, { method: 'HEAD' }), {
  params: Promise.resolve({ id }),
});
const post = (body: object = { idToken: 'valid', view: 'collected' }) => route.POST(new Request(endpoint + fixture.id, {
  method: 'POST', body: JSON.stringify(body),
}), { params: Promise.resolve({ id: fixture.id }) });

test('only the isolated Preview can warm the fixed endpoint without logs, auth or order reads', async t => {
  const log = t.mock.method(console, 'info', () => {});
  const ready = await head();
  assert.equal(ready.status, 204);
  assert.equal(ready.body, null);
  assert.match(ready.headers.get('cache-control') ?? '', /no-store/);
  assert.equal((await head(fixture.id)).status, 404);
  for (const change of [{ VERCEL_ENV: 'production' }, { APP_ENV: 'production' },
    { VERCEL_GIT_COMMIT_REF: 'other' }, { LINE_LIFF_ID_REFILL: 'other' }]) {
    process.env = { ...preview, ...change };
    for (const response of [await head(), await post()]) {
      assert.equal(response.status, 404);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    }
  }
  assert.equal(log.mock.callCount(), 0);
  assert.deepEqual(calls, []);
});

test('collected view checks identity and ownership, rejects unpaid, pending and review without reconciliation', async () => {
  assert.equal((await post({ view: 'collected' })).status, 401);
  assert.deepEqual(calls, ['auth']);
  const pending = { status: 'pending', purpose: 'refill', amount: 129 };
  for (const patch of [
    { customerId: 'other' }, { paidAt: null }, { status: 'paid_waiting_return' },
    { status: 'payment_pending', payments: [pending] }, { payments: [...fixture.payments, pending] },
    { payments: [{ ...pending, status: 'failed', callbackPayload: { RtnCode: '10300066' } }] },
    { auditLogs: [{ merchantId: 'store', action: 'ecpay_order_requires_review',
      paymentOrder: { refillOrderId: fixture.id, status: 'failed' } }] },
  ]) {
    calls.length = 0;
    order = { ...fixture, ...patch };
    const response = await post();
    assert.equal(response.status, 404);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    assert.doesNotMatch(await response.text(), /private|菜菜雞|my-order/);
    assert.deepEqual(calls, ['auth', 'read:my-order']);
  }
});

test('the original collected order retains store points and hides both serials and gateway data', async () => {
  const response = await post();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const data = await response.json();
  assert.deepEqual(calls, ['auth', 'read:my-order', 'points:owner', 'balance:owner:store']);
  assert.equal(data.order.id, fixture.id);
  assert.equal(data.order.status, 'completed');
  assert.equal(data.order.totalAmount, 129);
  assert.equal(data.order.pickupPoints, 'credited');
  assert.equal(data.order.pickupBalance, 0);
  assert.doesNotMatch(JSON.stringify(data), /private|ContainerSerial|callbackPayload|customerId/);
});

test('regular order reads still support orders awaiting pickup outside the isolated Preview', async () => {
  process.env.VERCEL_GIT_COMMIT_REF = 'other';
  order = { ...fixture, status: 'paid_waiting_return' };
  const response = await post({ idToken: 'valid' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).order.status, 'paid_waiting_return');
});
