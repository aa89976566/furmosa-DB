import assert from 'node:assert/strict';
import test from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { runScheduledCatalog } from '../catalog-scheduled.ts';

type Event = { entityType: string; entityId: string; newStatus: string; metadataJson?: string };
function harness(outcome = 'created_active', shouldFail = false) {
  const events: Event[] = [];
  const calls: Array<{ mode: 'create' | 'inspect'; limit: number }> = [];
  let locks = 0;
  const db = {
    $executeRaw: async () => { locks++; },
    statusAuditLog: {
      findFirst: async ({ where }: { where: { entityId: string; entityType: string } }) =>
        events.find(row => row.entityId === where.entityId && row.entityType === where.entityType) ?? null,
      create: async ({ data }: { data: Event }) => { events.push(data); },
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const run = async (mode: 'create' | 'inspect', limit: number) => {
    calls.push({ mode, limit });
    if (shouldFail) throw Error('test failure');
    return { mode, stagedCount: 9, examined: 1, rows: [{ variantId: 'v', outcome }], needsAttention: [{ productId: 'p', reason: 'PROFILE_REQUIRED' as const }], hasMore: false };
  };
  return { db: db as unknown as PrismaClient, run, events, calls, locks: () => locks };
}
const optedIn = { SHOPIFY_CATALOG_AUTOMATION_ENABLED: 'true', SHOPIFY_CATALOG_AUTOMATION_MODE: 'create' };
const time = (hhmm: string) => new Date('2026-12-19T' + hhmm + ':00Z');

test('disabled by default with no database read or write and no Shopify call', async () => {
  const h = harness();
  assert.deepEqual(await runScheduledCatalog(h.db, h.run, {}), { status: 'disabled' });
  assert.equal(h.locks(), 0);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.events, []);
});
test('enabled worker uses bounded create mode and records an actual aggregated outcome', async () => {
  const h = harness();
  const result = await runScheduledCatalog(h.db, h.run, optedIn, time('16:03'));
  assert.equal(result.status, 'finished');
  if (result.status !== 'finished') throw Error('Expected finished');
  assert.equal(result.stagedCount, 9);
  assert.equal(result.createdActive, 1);
  assert.deepEqual(result.reasonCounts, { PROFILE_REQUIRED: 1 });
  assert.deepEqual(h.calls, [{ mode: 'create', limit: 2 }]);
  assert.deepEqual(h.events.map(e => e.newStatus), ['STARTED', 'FINISHED']);
  assert.ok(h.locks() > 0);
});
test('five-minute ticks within the same hour run once, and next hour can run', async () => {
  const h = harness();
  await runScheduledCatalog(h.db, h.run, optedIn, time('16:03'));
  const repeat = await runScheduledCatalog(h.db, h.run, optedIn, time('16:10'));
  assert.equal(repeat.status, 'already_run');
  await runScheduledCatalog(h.db, h.run, optedIn, time('17:00'));
  assert.equal(h.calls.length, 2);
});
test('missing create mode runs inspect only; failures are visible and not retried until the next hour', async () => {
  const h = harness('created_draft', true);
  const flags = { SHOPIFY_CATALOG_AUTOMATION_ENABLED: 'true' };
  const first = await runScheduledCatalog(h.db, h.run, flags, time('16:05'));
  assert.equal(first.status, 'failed');
  assert.deepEqual(h.calls, [{ mode: 'inspect', limit: 2 }]);
  assert.equal(h.events.at(-1)?.newStatus, 'FAILED');
  assert.equal((await runScheduledCatalog(h.db, h.run, flags, time('16:10'))).status, 'already_run');
  assert.equal(h.calls.length, 1);
});
test('a failed creation row is reported as partial rather than successful', async () => {
  const h = harness('needs_attention');
  const result = await runScheduledCatalog(h.db, h.run, optedIn, time('16:05'));
  assert.equal(result.status, 'partial');
  assert.equal(h.events.at(-1)?.newStatus, 'PARTIAL');
});
