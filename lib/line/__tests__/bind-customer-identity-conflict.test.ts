import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import { prisma } from '@/lib/prisma';
import { findCustomerByLineUserId } from '../bind-customer';

const row = {
  id: 'customer-1',
  name: '測試會員甲',
  customerId: 'FM-TEST-1',
  lineDisplay: '測試顯示甲',
  signupStore: null,
  storeId: null,
  storeName: null,
  petName: null,
};

async function withCustomerStubs(
  rows: typeof row[],
  run: (findMany: ReturnType<typeof mock.fn>, findFirst: ReturnType<typeof mock.fn>) => Promise<void>,
) {
  const original = {
    findMany: prisma.customer.findMany,
    findFirst: prisma.customer.findFirst,
    update: prisma.customer.update,
    updateMany: prisma.customer.updateMany,
    create: prisma.customer.create,
  };
  const findMany = mock.fn(async () => rows);
  const findFirst = mock.fn(async () => rows[0] ?? null);
  const rejectWrite = async () => {
    throw new Error('唯讀查詢不得寫入');
  };

  prisma.customer.findMany = findMany as unknown as typeof prisma.customer.findMany;
  prisma.customer.findFirst = findFirst as unknown as typeof prisma.customer.findFirst;
  prisma.customer.update = rejectWrite as unknown as typeof prisma.customer.update;
  prisma.customer.updateMany = rejectWrite as unknown as typeof prisma.customer.updateMany;
  prisma.customer.create = rejectWrite as unknown as typeof prisma.customer.create;

  try {
    await run(findMany, findFirst);
  } finally {
    prisma.customer.findMany = original.findMany;
    prisma.customer.findFirst = original.findFirst;
    prisma.customer.update = original.update;
    prisma.customer.updateMany = original.updateMany;
    prisma.customer.create = original.create;
  }
}

test('空白 LINE user ID 不查資料庫也不建立新會員', async () => {
  await withCustomerStubs([], async (findMany, findFirst) => {
    assert.equal(await findCustomerByLineUserId('   '), null);
    assert.equal(findMany.mock.callCount(), 0);
    assert.equal(findFirst.mock.callCount(), 0);
  });
});

test('唯一 LINE user ID 只讀最多兩筆並回傳唯一會員', async () => {
  await withCustomerStubs([row], async (findMany, findFirst) => {
    assert.deepEqual(await findCustomerByLineUserId('  U-test-subject  '), row);
    assert.equal(findFirst.mock.callCount(), 0);
    assert.equal(findMany.mock.callCount(), 1);
    assert.deepEqual(findMany.mock.calls[0].arguments[0], {
      where: { lineUserId: 'U-test-subject' },
      take: 2,
      select: {
        id: true,
        name: true,
        customerId: true,
        lineDisplay: true,
        signupStore: true,
        storeId: true,
        storeName: true,
        petName: true,
      },
    });
  });
});

test('同一 LINE user ID 命中兩位會員時停止，不取第一筆也不洩漏識別資訊', async () => {
  const second = {
    ...row,
    id: 'customer-2',
    name: '測試會員乙',
    customerId: 'FM-TEST-2',
  };

  await withCustomerStubs([row, second], async (findMany, findFirst) => {
    let caught: unknown;
    try {
      await findCustomerByLineUserId('U-test-subject');
    } catch (error) {
      caught = error;
    }

    assert.ok(caught instanceof Error);
    assert.match(caught.message, /會員關聯待確認/);
    for (const secret of ['U-test-subject', row.name, row.customerId, second.name, second.customerId]) {
      assert.equal(caught.message.includes(secret), false);
    }
    assert.equal(findFirst.mock.callCount(), 0);
    assert.equal(findMany.mock.callCount(), 1);
  });
});
