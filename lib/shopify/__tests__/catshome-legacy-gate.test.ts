import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { guardLegacyOrderTx } from '../legacy-gate';

const catProduct = '3dfdef78-57e2-4753-9fb4-645393800c2d';
const ordinary = 'ordinary-fixture-product';
const source = { externalStore: 'isolated.myshopify.com', externalOrderId: '42', source: 'shopify' };
const snapshot = (variant: string) => ({
  schemaVersion: 1,
  order: { line_items: [{ id: '101', variant_id: variant, title: 'fixture', quantity: 1 }] },
});

function harness(fresh: Record<string, unknown>, initial: Record<string, unknown> = source) {
  const calls: string[] = [];
  const tx = {
    order: { findUnique: async ({ select }: { select: Record<string, unknown> }) => {
      const first = calls.length === 0;
      calls.push('read');
      const row = first ? initial : fresh;
      return Object.fromEntries(Object.keys(select).map(key => [key, row[key]]));
    } },
    $executeRaw: async () => { calls.push('lock'); },
  } as unknown as Prisma.TransactionClient;
  return { tx, calls };
}

for (const variant of ['68622234321273', '68622234354041']) {
  test(`legacy imported direct variant ${variant} cannot enter the whole-order shipment path`, async () => {
    const { tx, calls } = harness({ ...source, omsStatus: null, shopifySnapshot: snapshot(variant), items: [{ productId: ordinary }] });
    await assert.rejects(() => guardLegacyOrderTx(tx, 'isolated'), /廠商直寄/);
    assert.deepEqual(calls, ['read', 'lock', 'read']);
  });
}

test('legacy imported mixed order with an exact mapped HQ product is held even without a variant snapshot', async () => {
  const { tx } = harness({ ...source, omsStatus: null, shopifySnapshot: null, items: [{ productId: catProduct }, { productId: ordinary }] });
  await assert.rejects(() => guardLegacyOrderTx(tx, 'isolated'), /直寄混單/);
});

test('an unrelated Shopify legacy order can still use the original workflow', async () => {
  const { tx, calls } = harness({ ...source, omsStatus: null, shopifySnapshot: snapshot('123456'), items: [{ productId: ordinary }] });
  await assert.doesNotReject(() => guardLegacyOrderTx(tx, 'isolated'));
  assert.deepEqual(calls, ['read', 'lock', 'read']);
});

test('ordinary manual order remains unchanged', async () => {
  const row = { source: 'manual', externalStore: null, externalOrderId: null, omsStatus: null, shopifySnapshot: null, items: [{ productId: ordinary }] };
  const { tx, calls } = harness(row, row);
  await assert.doesNotReject(() => guardLegacyOrderTx(tx, 'isolated'));
  assert.deepEqual(calls, ['read', 'read']);
});

test('normal OMS enrollment still rejects after the lock', async () => {
  const { tx, calls } = harness({ ...source, omsStatus: 'NEW' });
  await assert.rejects(() => guardLegacyOrderTx(tx, 'isolated'), /OMS/);
  assert.deepEqual(calls, ['read', 'lock', 'read']);
});

test('an existing manual order with the exact mapped direct product cannot use whole-order actions', async () => {
  const row = { source: 'manual', externalStore: null, externalOrderId: null, omsStatus: null, shopifySnapshot: null,
    items: [{ productId: ordinary }, { productId: catProduct }] };
  const { tx } = harness(row, row);
  await assert.rejects(() => guardLegacyOrderTx(tx, 'isolated'), /直寄混單/);
});
