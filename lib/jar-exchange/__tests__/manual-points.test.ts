import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import {
  canAdjustMemberPoints,
  formatManualPointsNote,
  parseManualPointsInput,
} from '@/lib/jar-exchange/manual-points';

const valid = {
  customerId: 'customer-1',
  mode: 'add',
  amount: '10',
  reason: 'system_test',
  detail: 'LINE 綁定驗證',
  requestId: '123e4567-e89b-12d3-a456-426614174000',
};

test('manual points input produces a signed addition and audit note', () => {
  const result = parseManualPointsInput(valid);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.value.pointsChange, 10);
  assert.equal(formatManualPointsNote(result.value), '系統測試｜LINE 綁定驗證');
});

test('manual points deduction is signed and capped', () => {
  const deduction = parseManualPointsInput({ ...valid, mode: 'deduct', amount: '7' });
  assert.equal(deduction.ok, true);
  if (deduction.ok) assert.equal(deduction.value.pointsChange, -7);

  const tooLarge = parseManualPointsInput({ ...valid, amount: '1001' });
  assert.deepEqual(tooLarge, { ok: false, error: '點數必須是 1～1000 的整數' });
});

test('manual points requires a controlled reason and idempotency key', () => {
  assert.equal(parseManualPointsInput({ ...valid, reason: '' }).ok, false);
  assert.equal(parseManualPointsInput({ ...valid, requestId: 'bad-key' }).ok, false);
});

test('only HQ admin and staff can adjust points', () => {
  assert.equal(canAdjustMemberPoints('admin'), true);
  assert.equal(canAdjustMemberPoints('staff'), true);
  assert.equal(canAdjustMemberPoints('finance'), false);
  assert.equal(canAdjustMemberPoints('warehouse'), false);
});

test('補扣點依交易內的綁定，跨店舊表單不扣點，重送不重複入帳', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  let storeKey = 'store-b';
  let local = 13;
  type Entry = { id: string; sourceRefId: string; pointsChange: number; balanceAfter: number; createdAt: Date };
  type Tag = { entityId: string; newStatus: string };
  const entries: Entry[] = [];
  const tags: Tag[] = [];
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray) => {
      const statement = sql.join('');
      if (statement.includes('FOR UPDATE')) return [{ id: valid.customerId }];
      if (statement.includes('pg_advisory_xact_lock')) {
        assert.match(statement, /clock_timestamp\(\)/);
        return [{ ledgerTime: new Date(5000) }];
      }
      if (statement.includes('AS "storeKey"')) return [{ storeKey }];
      if (statement.includes('AS "pointsBalance"')) return [{ pointsBalance: local }];
      assert.fail('Unexpected points query');
    },
    customerService: { findUnique: async () => ({ serviceStatus: 'active' }) },
    memberPointsLedger: {
      findFirst: async ({ where }: { where: { sourceRefId?: string } }) =>
        where.sourceRefId ? entries.find(row => row.sourceRefId === where.sourceRefId)
          : entries.at(-1) ?? { id: 'old', balanceAfter: 38, createdAt: new Date(6000) },
      create: async ({ data }: { data: Omit<Entry, 'id'> }) => {
        const row = { ...data, id: 'entry-' + entries.length };
        entries.push(row);
        return row;
      },
    },
    statusAuditLog: {
      create: async ({ data }: { data: Tag }) => {
        tags.push(data);
        local += entries.at(-1)!.pointsChange;
      },
    },
  };
  const prisma = { $transaction: (run: (db: typeof tx) => Promise<unknown>) => run(tx) };
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === 'next/cache') return { revalidatePath: () => {} };
    if (request === '@/lib/auth') return { getCurrentUser: async () => ({ role: 'staff', userId: 'ci' }) };
    return original(request, ...args);
  });
  const { manualPointsAdjustment } = createRequire(import.meta.url)('@/app/(main)/jar-exchange/actions') as
    typeof import('@/app/(main)/jar-exchange/actions');
  mock.mock.restore();
  const form = new FormData();
  for (const [k, v] of Object.entries(valid)) form.set(k, v);
  form.set('mode', 'deduct');
  form.set('expectedStoreKey', 'store-a');
  const stale = await manualPointsAdjustment(form);
  assert.ok(!stale.ok && stale.error.includes('重新整理'));
  assert.deepEqual([entries.length, tags.length], [0, 0]);
  form.set('expectedStoreKey', storeKey);
  const first = await manualPointsAdjustment(form);
  assert.ok(first.ok && !first.duplicated && first.balanceBefore === 13 && first.balanceAfter === 3);
  assert.deepEqual([entries[0].sourceRefId, entries[0].balanceAfter], [valid.requestId, 28]);
  assert.deepEqual([tags[0].entityId, tags[0].newStatus], [entries[0].id, 'store:v1:store-b']);
  storeKey = 'store-a';
  local = 25;
  const duplicate = await manualPointsAdjustment(form);
  assert.ok(duplicate.ok && duplicate.duplicated && duplicate.balanceAfter === 25);
  assert.deepEqual([entries.length, tags.length], [1, 1]);
  // 舊版表單未送 expectedStoreKey，伺服器仍使用實際綁定。
  form.delete('expectedStoreKey');
  form.set('requestId', '123e4567-e89b-12d3-a456-426614174001');
  const legacy = await manualPointsAdjustment(form);
  assert.ok(legacy.ok && legacy.balanceAfter === 15);
  assert.deepEqual([entries[1].balanceAfter, tags[1].newStatus], [18, 'store:v1:store-a']);
  assert.deepEqual(entries.map(row => row.createdAt.getTime()), [6001, 6002]);
});
