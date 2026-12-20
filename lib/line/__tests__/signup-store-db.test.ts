import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_SIGNUP_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('隔離資料庫：LINE 並行補店只成功一次，停用後不改原店、點數、券及歷史訂單', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const key = randomUUID();
  const lineUserId = 'offline-' + key;
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  // Only the external identity provider is synthetic. Requests still use the real
  // member lookup, store selection, transaction, POS filter and order eligibility.
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/line/verify-id-token') return {
      verifyLineIdToken: async (idToken: string) => {
        if (idToken !== key) throw new Error('Invalid offline identity');
        return { sub: lineUserId };
      },
    };
    return original(request, ...args);
  });
  const load = createRequire(import.meta.url);
  const { completeMissingLineCustomerStore, getLineMemberDashboard, LineCustomerInputError } =
    load('../liff-customer') as typeof import('../liff-customer');
  const { POST: readMember } = load('@/app/api/line/liff/me/route') as typeof import('@/app/api/line/liff/me/route');
  mock.mock.restore();
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  const { listSignupStores, SignupStoreUnavailableError } = await import('@/lib/stores/signup-stores');
  const { createLineCustomerRecord } = await import('@/lib/customers/create-customer');
  const { buildPosMemberFilter } = await import('@/lib/refill/pos-member-scope');
  const { getRefillEligibility } = await import('@/lib/refill/service');

  const partner = async (label: string) => {
    const slug = 'ci_' + label + '_' + key.replaceAll('-', '_');
    const name = '合作門市 ' + label + ' ' + key;
    const merchant = await prisma.merchant.create({
      data: { merchantId: slug.toUpperCase().replaceAll('_', '-'), name, status: 'active' },
    });
    await prisma.store.create({ data: { slug, name, secretToken: randomUUID() } });
    await prisma.merchantCommercialModule.create({ data: {
      merchantId: merchant.id, mode: 'jar_exchange', effectiveFrom: new Date('2024-01-01'),
    } });
    return { slug, name, id: merchant.id };
  };
  const [a, b, expired] = await Promise.all(['a', 'b', 'c'].map(partner));
  await prisma.merchantCommercialModule.updateMany({
    where: { merchantId: expired.id }, data: { effectiveUntil: new Date('2024-02-01') },
  });
  const options = async () => new Set((await listSignupStores()).map(row => row.slug));
  const first = await options();
  assert.ok(first.has(a.slug) && first.has(b.slug) && !first.has(expired.slug));
  const newProfile = { name: '合成新會員', lineUserId: 'new-' + key };
  await assert.rejects(createLineCustomerRecord({ ...newProfile, signupStore: expired.slug }), SignupStoreUnavailableError);
  const created = await createLineCustomerRecord({ ...newProfile, signupStore: a.slug });
  assert.equal(created.storeName, a.name);
  assert.equal(await prisma.customer.count({ where: buildPosMemberFilter(a.slug, created.customerId) }), 1);
  assert.equal(await prisma.customer.count({ where: buildPosMemberFilter(b.slug, created.customerId) }), 0);

  const member = await prisma.customer.create({
    data: { customerId: 'signup-' + key, name: '合成會員', lineUserId },
  });
  const bind = (slug: string, idToken: string = key) => completeMissingLineCustomerStore({ idToken, signupStore: slug });
  await assert.rejects(bind(a.slug, 'invalid'), /Invalid offline identity/);
  await assert.rejects(bind(expired.slug), LineCustomerInputError);
  assert.deepEqual(await prisma.customer.findUniqueOrThrow({ where: { id: member.id } }), member);
  const results = await Promise.allSettled([bind(a.slug), bind(b.slug)]);
  assert.equal(results.filter(r => r.status === 'fulfilled' && r.value.updated).length, 1);
  for (const result of results) {
    if (result.status === 'rejected') assert.ok(result.reason instanceof LineCustomerInputError);
  }
  const bound = await prisma.customer.findUniqueOrThrow({ where: { id: member.id } });
  const [owner, other] = bound.storeId === a.slug ? [a, b] : [b, a];
  assert.equal(bound.storeId, owner.slug);
  assert.equal(bound.signupStore, owner.slug);
  assert.equal(bound.storeName, owner.name);
  assert.equal((await bind(other.slug)).updated, false);
  const eligibility = () => getRefillEligibility({ customerId: member.id, customerName: member.name });
  assert.equal((await eligibility()).store.merchantId, owner.id);

  const where = { customerId: member.id };
  await prisma.memberPointsLedger.create({ data: {
    ...where, sourceType: 'manual_adjustment', pointsChange: 3, balanceAfter: 3,
  } });
  await prisma.groomingCoupon.create({ data: {
    ...where, couponCode: key, storeId: owner.slug, storeName: owner.name,
    discountAmount: 200, pointsUsed: 10, expiresAt: new Date(Date.now() + 86_400_000),
  } });
  const history = await prisma.refillOrder.create({ data: {
    ...where, merchantId: owner.id, orderType: 'first', deliveryMode: 'first',
    baseAmount: 129, totalAmount: 129, status: 'completed',
  } });
  const snapshot = () => Promise.all([
    prisma.customer.findUniqueOrThrow({ where: { id: member.id } }),
    prisma.memberPointsLedger.findMany({ where }), prisma.groomingCoupon.findMany({ where }),
    prisma.refillOrder.findMany({ where }),
  ]);
  const before = await snapshot();
  await prisma.merchantCommercialModule.updateMany({
    where: { merchantId: owner.id }, data: { mode: 'consignment' },
  });
  assert.equal((await options()).has(owner.slug), false);
  await assert.rejects(eligibility, { code: 'STORE_NOT_READY' });
  await prisma.merchantCommercialModule.updateMany({
    where: { merchantId: owner.id }, data: { mode: 'jar_exchange' },
  });
  assert.equal((await options()).has(owner.slug), true);
  await prisma.merchant.update({ where: { id: owner.id }, data: { status: 'inactive' } });
  const second = await options();
  assert.ok(!second.has(owner.slug) && second.has(other.slug));
  await assert.rejects(eligibility, { code: 'STORE_NOT_READY' });
  assert.equal((await bind(other.slug)).updated, false);
  const dashboard = await getLineMemberDashboard(key);
  assert.ok(dashboard.registered && dashboard.hasStoreBinding);
  assert.equal(dashboard.storeName, owner.name);
  assert.equal(dashboard.totalPointsBalance, 3);
  assert.equal(dashboard.pointsBalance, 0, '來源店家不明的舊點數只保留總帳');
  assert.equal(dashboard.rewardProgress.remaining, 10);
  assert.equal(dashboard.availableCoupons[0]?.couponCode, key);
  assert.equal(dashboard.recentPreorders[0]?.id, history.id);
  assert.deepEqual(await snapshot(), before);

  await t.test('LIFF 點數頁不查獎勵選單，保留原店會員、預購與既有券，舊版請求仍有選單', async sub => {
    const operations: string[] = [];
    let catalogueReads = 0;
    let observing = true;
    sub.after(() => { observing = false; });
    // Keep the real dashboard queries and count actual catalogue reads. The
    // synthetic menu item makes the default response independent of CI seeds.
    const menu = { rewardCode: key, rewardName: '測試獎勵', rewardType: 'gift', pointsRequired: 5 };
    prisma.$use(async (params, next) => {
      if (!observing) return next(params);
      operations.push(params.action);
      if (params.model === 'RewardCatalog' && params.action === 'findMany') {
        catalogueReads++;
        return [menu];
      }
      return next(params);
    });
    const post = (body: { idToken?: string; includeRewards?: boolean }) =>
      readMember(new Request('https://line.example.test/api/line/liff/me', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }));
    for (const idToken of [undefined, 'invalid']) {
      const denied = await post({ idToken, includeRewards: false });
      assert.equal(denied.status, 400);
      assert.deepEqual(Object.keys(await denied.json()), ['error']);
    }
    assert.deepEqual(operations, [], '未通過驗證不得讀取會員、點數或獎勵');

    const summary = await post({ idToken: key, includeRewards: false });
    assert.equal(summary.status, 200);
    const data = await summary.json();
    assert.equal(data.dashboard.customerCode, member.customerId);
    assert.deepEqual(data, { dashboard, rewards: [] });
    assert.equal(catalogueReads, 0);

    const legacy = await post({ idToken: key });
    assert.equal(legacy.status, 200);
    assert.deepEqual(await legacy.json(), { dashboard, rewards: [{ index: 1, ...menu }] });
    assert.equal(catalogueReads, 1);
    for (const action of operations) assert.match(action, /^(find\w+|count|aggregate|groupBy|queryRaw)$/);
    assert.deepEqual(await snapshot(), before);
  });
});
