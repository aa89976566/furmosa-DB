import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import type { JarMemberWorkspaceRow } from '@/components/jar-exchange/jar-member-workspace';

test('HQ 詳情、換罐操作、會員列表只用本店 2 點，保留跨店 10 點流水且列表一次查詢', async t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  const load = createRequire(import.meta.url);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'React');
  Object.assign(globalThis, { React: load('react') });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'React', previous);
    else Reflect.deleteProperty(globalThis, 'React');
  });
  const globalEntry = { balanceAfter: 10, createdAt: new Date(5000) };
  const member = {
    id: 'm', name: '合成會員', customerId: 'offline', storeId: 'B', signupStore: 'B', storeName: '乙店',
    services: [{ serviceType: 'jar_exchange', serviceStatus: 'active' }],
    _count: { jarCodesRedeemed: 10, pointsLedger: 10, rewardRedemptions: 0, groomingCoupons: 0 },
  };
  const members = [member, { ...member, id: 'other' }];
  const empty = { findMany: async () => [], count: async () => 0 };
  let batches = 0;
  const prisma = {
    customer: { findUnique: async () => member, findMany: async () => members },
    appointment: empty, order: empty, jarCode: empty, groomingCoupon: empty,
    rewardCatalog: empty, rewardRedemption: empty, refillOrder: empty, statusAuditLog: empty,
    customerService: { findUnique: async () => member.services[0] },
    memberPointsLedger: {
      findFirst: async () => globalEntry, findMany: async () => [globalEntry],
      aggregate: async () => ({ _sum: { pointsChange: null } }),
    },
    $queryRaw: async (parts: TemplateStringsArray, subquery: { sql: string; values: unknown[] }, ids?: { values: unknown[] }) => {
      assert.match(parts.join(''), /AS "pointsBalance"/);
      if (!ids) {
        assert.ok(subquery.values.includes(member.id) && subquery.values.includes('B'));
        return [{ pointsBalance: 2 }];
      }
      batches++;
      assert.match(subquery.sql, /c\.store_id[\s\S]*c\.signup_store/);
      assert.deepEqual(ids.values, ['m', 'other']);
      return [
        { ...member, id: 'other', pointsBalance: 0, lastExchangeAt: null },
        { ...member, pointsBalance: 2, lastExchangeAt: globalEntry.createdAt },
      ];
    },
  };
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mocks = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma };
    if (request === '@/lib/jar-exchange/services') return { syncCustomerServices: async () => {} };
    if (typeof request === 'string' && request.startsWith('@/components/')) return {};
    return original(request, ...args);
  });
  const { loadCustomerDetail } = load('../load-customer-detail') as typeof import('../load-customer-detail');
  const actions = load('@/app/(main)/customers/[id]/jar-exchange/actions/page').default;
  const list = load('@/app/(main)/jar-exchange/members/page').default;
  mocks.mock.restore();

  const detail = await loadCustomerDetail(member.id);
  assert.equal(detail?.pointsBalance, 2);
  assert.equal(detail?.recentPointsLedger[0].balanceAfter, 10);
  const page = await actions({ params: Promise.resolve({ id: member.id }) });
  assert.equal(page.props.children[1].props.children.props.children.props.pointsBalance, 2);
  const rows = async (): Promise<JarMemberWorkspaceRow[]> => (await list()).props.children[1].props.rows;
  assert.deepEqual((await rows()).map(row => [row.id, row.points, row.lastExchangeAt]), [
    ['m', 2, globalEntry.createdAt.toISOString()], ['other', 0, null],
  ]);
  assert.equal(batches, 1);
  members.length = 0;
  assert.deepEqual(await rows(), []);
  assert.equal(batches, 1);
  member.services.length = 0;
  assert.equal((await loadCustomerDetail(member.id))?.pointsBalance, 2, '停用服務也不可顯示總額為可用點數');
});
