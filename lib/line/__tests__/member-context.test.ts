import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readLinePointsCard, resolveLineMemberContext } from '../member-context';

const baseCustomer = {
  id: 'cus_1',
  name: 'Test 99',
  customerId: 'FURMOSA-0099',
  lineDisplay: 'Test',
  signupStore: null,
  storeId: null,
  storeName: null,
  petName: '小白',
};

it('points read is fresh, scoped to one LINE account and uses deterministic ledger order', {
  skip: process.env.CI !== 'true' || process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL,
}, async () => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(url.protocol, 'postgresql:');
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  assert.equal(url.pathname, '/ci');
  assert.equal(url.username, 'ci');
  assert.equal(url.search, '');
  const { prisma } = await import('@/lib/prisma');
  const uid = 'U' + randomUUID();
  const other = 'U' + randomUUID();
  const create = (lineUserId: string) => prisma.customer.create({
    data: { customerId: randomUUID(), name: 'CI', lineUserId },
  });
  try {
    assert.equal((await readLinePointsCard(uid)).member.state, 'guest');
    const owner = await create(uid);
    const second = await create(other);
    const empty = await readLinePointsCard(uid);
    assert.equal(empty.member.state, 'member_missing_store');
    assert.equal(empty.pointsBalance, 0);
    await prisma.customer.update({ where: { id: owner.id }, data: { signupStore: 'legacy' } });
    const createdAt = new Date();
    await prisma.memberPointsLedger.createMany({ data: [
      { id: uid + 'a', customerId: owner.id, sourceType: 'manual_adjustment', createdAt, pointsChange: 11, balanceAfter: 11 },
      { id: uid + 'b', customerId: owner.id, sourceType: 'manual_adjustment', createdAt, pointsChange: -10, balanceAfter: 1 },
      { id: uid + 'c', customerId: second.id, sourceType: 'manual_adjustment', createdAt, pointsChange: 27, balanceAfter: 27 },
    ] });
    await prisma.jarCode.createMany({ data: [
      { code: uid + '1', status: 'used', redeemedByCustomerId: owner.id },
      { code: uid + '2', status: 'issued', redeemedByCustomerId: owner.id },
      { code: uid + '3', status: 'used', redeemedByCustomerId: second.id },
    ] });
    const card = await readLinePointsCard(uid);
    assert.equal(card.member.storeId, 'legacy');
    assert.equal(card.pointsBalance, 1);
    assert.equal(card.storePointsBalance, 0);
    assert.equal(card.jarsDeposited, 1);
    await prisma.customer.update({ where: { id: second.id }, data: { lineUserId: uid } });
    await assert.rejects(readLinePointsCard(uid), /Ambiguous/);
  } finally {
    await prisma.jarCode.deleteMany({ where: { code: { startsWith: uid } } });
    await prisma.customer.deleteMany({ where: { lineUserId: { in: [uid, other] } } });
    await prisma.$disconnect();
  }
});

describe('resolveLineMemberContext', () => {
  it('classifies a missing customer as guest', async () => {
    const result = await resolveLineMemberContext('U-guest', {
      findCustomer: async () => null,
    });
    assert.deepEqual(result, { state: 'guest', customer: null, storeId: null, storeName: null });
  });

  it('classifies an existing member without a store without creating another member', async () => {
    const customer = { ...baseCustomer };
    const result = await resolveLineMemberContext('U-missing-store', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_missing_store');
    assert.equal(result.customer, customer);
    assert.equal(result.storeId, null);
  });

  it('uses the existing store binding for a ready member', async () => {
    const customer = { ...baseCustomer, storeId: 'mer_0029', storeName: '好好寵物美容' };
    const result = await resolveLineMemberContext('U-ready', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_ready');
    assert.equal(result.storeId, 'mer_0029');
    assert.equal(result.storeName, '好好寵物美容');
  });

  it('treats a legacy signup store as the same member store binding', async () => {
    const customer = { ...baseCustomer, signupStore: 'haohao-pet-grooming' };
    const result = await resolveLineMemberContext('U-legacy-store', {
      findCustomer: async () => customer,
    });
    assert.equal(result.state, 'member_ready');
    assert.equal(result.storeId, 'haohao-pet-grooming');
  });

  it('coalesces concurrent lookups for the same LINE user', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const findCustomer = async () => {
      calls += 1;
      await gate;
      return { ...baseCustomer, storeId: 'mer_0029' };
    };

    const first = resolveLineMemberContext('U-concurrent', { findCustomer });
    const second = resolveLineMemberContext('U-concurrent', { findCustomer });
    release();
    const [a, b] = await Promise.all([first, second]);

    assert.equal(calls, 1);
    assert.deepEqual(a, b);
  });
});
