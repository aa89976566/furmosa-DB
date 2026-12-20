import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { prisma } from '@/lib/prisma';
import { getRefillEligibility } from '@/lib/refill/service';

test('換罐預購區分原店已下架、未綁定與店家缺貨', async (t) => {
  let binding: string | null = 'merchant-old';
  let active = false;
  let periods: Array<{ effectiveFrom: Date; effectiveUntil: Date | null }> = [];
  const merchant = { id: 'merchant-old', merchantId: 'MER-OLD', name: '原合作店', status: 'active' };

  // Prisma delegates resolve their methods through a proxy.
  const mock = (delegate: object, key: string, implementation: () => Promise<unknown>) => {
    const target = delegate as Record<string, unknown>;
    const original = target[key];
    const fn = t.mock.fn(implementation);
    target[key] = fn;
    t.after(() => { target[key] = original; });
    return fn;
  };
  mock(prisma.customer, 'findUnique', async () => ({
    name: '會員', petName: null, storeId: binding, signupStore: null, storeName: null,
  }));
  mock(prisma.jarCode, 'count', async () => 0);
  mock(prisma.refillOrder, 'findMany', async () => []);
  mock(prisma.refillFlavour, 'findMany', async () => []);
  mock(prisma.merchant, 'findMany', async () => active ? [merchant] : []);
  mock(prisma.merchant, 'findUnique', async () => merchant);
  mock(prisma.merchantCommercialModule, 'findMany', async () =>
    periods.map(period => ({ mode: 'jar_exchange', ...period })));
  mock(prisma.store, 'findMany', async () => []);
  mock(prisma.store, 'findUnique', async () => ({ slug: 'mer_old', name: '原合作店' }));
  const stock = mock(prisma.merchantRefillStock, 'findMany', async () => []);
  const eligibility = () => getRefillEligibility({ customerId: 'member', customerName: '會員' });

  await assert.rejects(eligibility, {
    code: 'STORE_NOT_READY',
    message: /聯絡匠寵協助更換合作店家/,
  });
  binding = null;
  await assert.rejects(eligibility, { code: 'STORE_NOT_BOUND' });
  assert.equal(stock.mock.callCount(), 0);

  binding = 'merchant-old';
  active = true;
  periods = [{ effectiveFrom: new Date(0), effectiveUntil: new Date(1) }];
  await assert.rejects(eligibility, { code: 'STORE_NOT_READY' });
  assert.equal(stock.mock.callCount(), 0);

  periods.push({ effectiveFrom: new Date(0), effectiveUntil: null });
  const result = await eligibility();
  assert.equal(result.store.merchantId, merchant.id);
  assert.equal(result.flavours.some((flavour) => flavour.available), false);
  assert.equal(stock.mock.callCount(), 1);
});

const ciDatabase = process.env.CI === 'true' && process.env.NODE_ENV === 'test'
  ? process.env.DATABASE_URL
  : undefined;

test('已下架店家的會員仍保留原店點數、可用折價券與歷史訂單', {
  skip: ciDatabase ? false : 'requires the isolated CI database',
}, async (t) => {
  const url = new URL(ciDatabase!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');
  t.after(() => prisma.$disconnect());

  const key = randomUUID();
  const merchant = await prisma.merchant.create({
    data: { merchantId: `ci-closed-${key}`, name: `CI 換罐停用店 ${key}`, status: 'active' },
  });
  await prisma.store.create({
    data: { slug: merchant.merchantId.toLowerCase(), name: merchant.name, secretToken: `ci-${key}` },
  });
  await prisma.merchantCommercialModule.create({
    data: {
      merchantId: merchant.id, mode: 'jar_exchange',
      effectiveFrom: new Date('2025-01-01'), effectiveUntil: new Date('2025-01-31'),
    },
  });
  const customer = await prisma.customer.create({
    data: { customerId: `ci-closed-${key}`, name: 'CI 測試會員', storeName: merchant.name },
  });
  await prisma.memberPointsLedger.create({
    data: { customerId: customer.id, sourceType: 'manual_adjustment', pointsChange: 1, balanceAfter: 1 },
  });
  await prisma.groomingCoupon.create({
    data: {
      customerId: customer.id, couponCode: `ci-${key}`, storeId: merchant.merchantId,
      storeName: merchant.name, discountAmount: 200, pointsUsed: 10,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  await prisma.refillOrder.create({
    data: {
      customerId: customer.id, merchantId: merchant.id, orderType: 'first', deliveryMode: 'first',
      baseAmount: 129, totalAmount: 129, status: 'completed',
    },
  });

  const memberData = () => Promise.all([
    prisma.customer.findUniqueOrThrow({ where: { id: customer.id } }),
    prisma.memberPointsLedger.findMany({ where: { customerId: customer.id } }),
    prisma.groomingCoupon.findMany({ where: { customerId: customer.id } }),
    prisma.refillOrder.findMany({ where: { customerId: customer.id } }),
  ]);
  const before = await memberData();
  await assert.rejects(() => getRefillEligibility({
    customerId: customer.id, customerName: customer.name,
  }), { code: 'STORE_NOT_READY', message: /聯絡匠寵協助更換合作店家/ });
  assert.deepEqual(await memberData(), before);
});
