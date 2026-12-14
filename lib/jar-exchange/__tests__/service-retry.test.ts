import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { ensureJarExchangeService } from '../services';

const identity = { customerId: 'demo', serviceType: 'jar_exchange' };
const where = { customerId_serviceType: identity };
const active = {
  ...identity, id: 'existing', serviceStatus: 'active', endedAt: null, notes: 'preserve',
};

test('concurrent first enablement shares the unique member service; later retries do not write', async () => {
  let row: typeof active | null = null;
  let attempts = 0;
  let inserts = 0;
  const db = { customerService: {
    async findUnique(input: unknown) {
      assert.deepEqual(input, { where });
      return row;
    },
    async createMany(input: { skipDuplicates: boolean; data: unknown[] }) {
      assert.deepEqual(input.data, [{ ...identity, serviceStatus: 'active', notes: '換罐返航' }]);
      attempts++;
      if (row && !input.skipDuplicates) throw new Error('duplicate');
      if (row) return { count: 0 };
      inserts++;
      row = { ...active, notes: '換罐返航' };
      return { count: 1 };
    },
    async findUniqueOrThrow(input: unknown) {
      assert.deepEqual(input, { where });
      assert.ok(row);
      return row;
    },
  } } as unknown as Prisma.TransactionClient;
  const both = await Promise.all([ensureJarExchangeService(db, 'demo'), ensureJarExchangeService(db, 'demo')]);
  assert.deepEqual(both.map(s => s.id), ['existing', 'existing']);
  assert.equal((await ensureJarExchangeService(db, 'demo')).id, 'existing');
  assert.equal(attempts, 2);
  assert.equal(inserts, 1);
});

test('reactivation keeps the original row and notes and returns current status', async () => {
  const db = { customerService: {
    async findUnique() { return { ...active, serviceStatus: 'closed', endedAt: new Date() }; },
    async update(input: unknown) {
      assert.deepEqual(input, { where: {id:active.id}, data: { serviceStatus: 'active', endedAt: null } });
      return active;
    },
  } } as unknown as Prisma.TransactionClient;
  assert.deepEqual(await ensureJarExchangeService(db, 'demo'), active);
});

test('real write errors and missing winning rows are never treated as successful retries', async () => {
  for (const step of ['insert', 'read']) {
    const failure = new Error(step);
    const db = { customerService: {
      async findUnique() { return null; },
      async createMany() {
        if (step === 'insert') throw failure;
        return { count: 0 };
      },
      async findUniqueOrThrow() { throw failure; },
    } } as unknown as Prisma.TransactionClient;
    await assert.rejects(ensureJarExchangeService(db, 'demo'), failure);
  }
});
