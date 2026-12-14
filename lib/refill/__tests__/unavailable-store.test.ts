import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prisma } from '@/lib/prisma';
import { getRefillEligibility } from '@/lib/refill/service';

test('換罐預購區分原店已下架、未綁定與店家缺貨', async (t) => {
  let binding: string | null = 'merchant-old';
  let active = false;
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
  mock(prisma.store, 'findMany', async () => []);
  mock(prisma.store, 'findUnique', async () => ({ slug: 'mer_old', name: '原合作店' }));
  const stock = mock(prisma.merchantRefillStock, 'findMany', async () => []);
  const eligibility = () => getRefillEligibility({ customerId: 'member', customerName: '會員' });

  await assert.rejects(eligibility, {
    code: 'STORE_NOT_READY',
    message: /聯絡匠寵總部（HQ）協助更換合作店家/,
  });
  binding = null;
  await assert.rejects(eligibility, { code: 'STORE_NOT_BOUND' });
  assert.equal(stock.mock.callCount(), 0);

  binding = 'merchant-old';
  active = true;
  const result = await eligibility();
  assert.equal(result.store.merchantId, merchant.id);
  assert.equal(result.flavours.some((flavour) => flavour.available), false);
  assert.equal(stock.mock.callCount(), 1);
});
