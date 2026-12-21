import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '@/lib/prisma';
import { createRefillOrder } from '@/lib/refill/service';

test('a concurrent matching order wins, and a reused key cannot silently change customer, flavour, type or shop', async t => {
  const request = {
    customerId: 'owner', requestedFlavourId: 'chicken', requestedOrderType: 'first' as const,
    idempotencyKey: 'key-2',
  };
  const existing = {
    id: 'existing', customerId: 'owner', merchantId: 'm1', requestedFlavourId: 'chicken',
    orderType: 'first', status: 'payment_pending', totalAmount: 129, idempotencyKey: 'key-1',
  };
  const merchant = { id: 'm1', merchantId: 'MER-1', name: '測試店', status: 'active' };
  let keyed: typeof existing | null = null;
  let inserted = 0;
  let hasLock = false;
  function replace(delegate: object, key: string, value: unknown) {
    const target = delegate as Record<string, unknown>;
    const old = target[key];
    target[key] = value;
    t.after(() => { target[key] = old; });
  }
  replace(prisma.customer, 'findUnique', async () => ({ storeId: 'm1', signupStore: null }));
  replace(prisma.merchant, 'findMany', async () => [merchant]);
  replace(prisma.merchant, 'findUnique', async () => merchant);
  replace(prisma.store, 'findUnique', async () => ({ name: merchant.name, slug: 'mer_1' }));
  replace(prisma.merchantCommercialModule, 'findMany', async () => []);
  replace(prisma.refillFlavour, 'findFirst', async () => ({ id: 'chicken', name: '菜菜雞' }));
  replace(prisma.refillOrder, 'findUnique', async () => keyed);
  // This fixture has a pending order and no failed or closed orders under review.
  // Exercise the real review filter without falling through to a live database.
  replace(prisma.refillOrder, 'findMany', async ({ where }: { where: {
    OR: { customerId: string; merchantId: string; orderType: string; requestedFlavourId: string }[];
    status: { in: string[] };
  } }) => {
    assert.equal(where.OR.length, 1);
    const offer = where.OR[0];
    assert.deepEqual([offer.customerId, offer.merchantId, offer.orderType, offer.requestedFlavourId],
      ['owner', 'm1', 'first', 'chicken']);
    assert.ok(where.status.in.includes('payment_failed'));
    assert.ok(!where.status.in.includes(existing.status));
    return [];
  });
  // Before the lock another tab is still committing. The row is visible only once it finishes.
  replace(prisma.refillOrder, 'findFirst', async ({ where }: { where: Record<string, unknown> }) => {
    if (!hasLock) return null;
    assert.equal(where.customerId, 'owner');
    assert.equal(where.merchantId, 'm1');
    assert.equal(where.orderType, 'first');
    assert.equal(where.requestedFlavourId, 'chicken');
    return existing;
  });
  replace(prisma, '$queryRaw', async (parts: TemplateStringsArray, value: string) => {
    assert.match(parts.join('?'), /"Customer".*FOR (?:NO KEY )?UPDATE/is);
    assert.equal(value, 'owner');
    hasLock = true;
    return [{ id: 'owner' }];
  });
  replace(prisma, '$transaction', async (fn: (tx: typeof prisma) => unknown) => {
    try { return await fn(prisma); } finally { hasLock = false; }
  });
  replace(prisma.merchantRefillStock, 'findFirst', async () => ({ id: 'stock' }));
  replace(prisma.refillOrder, 'create', async () => { inserted++; return { ...existing, id: 'second' }; });
  replace(prisma.refillAuditLog, 'create', async () => ({}));
  const result = await createRefillOrder(request);
  assert.equal(result.order.id, 'existing');
  assert.equal(result.reused, true);
  assert.equal(inserted, 0);
  for (const change of [{ customerId: 'other' }, { merchantId: 'elsewhere' },
    { requestedFlavourId: 'beef' }, { orderType: 'exchange' }]) {
    keyed = { ...existing, idempotencyKey: 'key-2', ...change };
    await assert.rejects(createRefillOrder(request), { code: 'ORDER_REQUEST_MISMATCH' });
  }
  assert.equal(inserted, 0);
});
