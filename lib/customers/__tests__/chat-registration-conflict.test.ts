import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { Prisma } from '@prisma/client';

import { createCustomerRecord } from '@/lib/customers/create-customer';
import { prisma } from '@/lib/prisma';

const lineUserId = `U${'c'.repeat(32)}`;
const input = {
  name: '同名測試會員',
  phone: '0912000000',
  lineUserId,
  lineDisplay: '測試 LINE',
  petSpecies: 'dog' as const,
  petName: '測試毛孩',
};

const created = {
  id: 'new-member',
  customerId: 'furmosa-0002',
  name: input.name,
  phone: input.phone,
  address: null,
  preferredShippingMethod: null,
  preferredCvsBrand: null,
  preferredCvsStoreId: null,
  preferredCvsStoreName: null,
};

async function withCreateStubs(
  conflict: { id: string } | null,
  run: (state: {
    conflictQueries: unknown[];
    createArgs: unknown[];
    directCreateCalls: () => number;
    updateCalls: () => number;
    updateManyCalls: () => number;
    transactionOptions: () => unknown;
  }) => Promise<void>,
) {
  const original = {
    transaction: prisma.$transaction,
    findMany: prisma.customer.findMany,
    create: prisma.customer.create,
  };
  const conflictQueries: unknown[] = [];
  const createArgs: unknown[] = [];
  let directCreateCalls = 0;
  let updateCalls = 0;
  let updateManyCalls = 0;
  let transactionOptions: unknown;

  const tx = {
    customer: {
      findFirst: async (args: unknown) => {
        conflictQueries.push(args);
        return conflict;
      },
      create: async (args: unknown) => {
        createArgs.push(args);
        return created;
      },
      update: async () => {
        updateCalls += 1;
        throw new Error('聊天建戶不得更新既有會員');
      },
      updateMany: async () => {
        updateManyCalls += 1;
        throw new Error('聊天建戶不得解除或移轉既有綁定');
      },
    },
  } as unknown as Prisma.TransactionClient;

  prisma.customer.findMany = mock.fn(async () => [
    { customerId: 'furmosa-0001' },
  ]) as unknown as typeof prisma.customer.findMany;
  prisma.customer.create = mock.fn(async () => {
    directCreateCalls += 1;
    return created;
  }) as unknown as typeof prisma.customer.create;
  prisma.$transaction = mock.fn(async (callback: unknown, options?: unknown) => {
    transactionOptions = options;
    return (callback as (client: Prisma.TransactionClient) => Promise<unknown>)(tx);
  }) as unknown as typeof prisma.$transaction;

  try {
    await run({
      conflictQueries,
      createArgs,
      directCreateCalls: () => directCreateCalls,
      updateCalls: () => updateCalls,
      updateManyCalls: () => updateManyCalls,
      transactionOptions: () => transactionOptions,
    });
  } finally {
    prisma.$transaction = original.transaction;
    prisma.customer.findMany = original.findMany;
    prisma.customer.create = original.create;
  }
}

test('聊天確認建戶時 LINE user ID 已存在就拒絕且不寫入', async () => {
  await withCreateStubs({ id: 'existing-member' }, async (state) => {
    await assert.rejects(
      createCustomerRecord(input),
      /已綁定其他會員.*本人驗證/,
    );

    assert.deepEqual(state.conflictQueries, [{
      where: { lineUserId },
      select: { id: true },
    }]);
    assert.equal(state.createArgs.length, 0);
    assert.equal(state.directCreateCalls(), 0);
    assert.equal(state.updateCalls(), 0);
    assert.equal(state.updateManyCalls(), 0);
  });
});

test('同名同手機但 LINE 身分未命中時只建立權益獨立的新會員', async () => {
  await withCreateStubs(null, async (state) => {
    const result = await createCustomerRecord(input);

    assert.equal(result.id, created.id);
    assert.deepEqual(state.conflictQueries, [{
      where: { lineUserId },
      select: { id: true },
    }]);
    assert.equal(state.createArgs.length, 1);
    assert.equal(state.directCreateCalls(), 0);
    assert.equal(state.updateCalls(), 0);
    assert.equal(state.updateManyCalls(), 0);
    assert.deepEqual(state.transactionOptions(), { isolationLevel: 'Serializable' });

    const data = (state.createArgs[0] as { data: Record<string, unknown> }).data;
    assert.equal(data.name, input.name);
    assert.equal(data.phone, input.phone);
    assert.equal(data.lineUserId, lineUserId);
    for (const protectedField of [
      'totalSpent',
      'hasActiveSubscription',
      'tags',
      'pointsLedger',
      'rewardRedemptions',
    ]) {
      assert.equal(protectedField in data, false, `不得沿用舊會員權益欄位 ${protectedField}`);
    }
  });
});
