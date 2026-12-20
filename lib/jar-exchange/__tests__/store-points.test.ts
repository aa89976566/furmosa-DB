import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import {
  getMemberStorePointsBalance, getStorePointsBalance, recordStorePointsAttribution,
  resolveMemberPointsStore, storePointsSql,
} from '../store-points';

test('店家與會員識別只經由綁定參數傳入，單一查詢可嵌入 LINE 會員卡', () => {
  const values = ['合成會員 51', '門市 19', '原店 7'];
  const query = storePointsSql(Prisma.sql`${values[0]}`, Prisma.sql`${values[1]}`, Prisma.sql`${values[2]}`);
  assert.deepEqual([...query.values].sort(), [...values].sort());
  for (const value of values) assert.ok(!query.text.includes(value));

  const card = Prisma.sql`SELECT ${storePointsSql(Prisma.sql`c.id`, Prisma.sql`c.store_id`,
    Prisma.sql`c.signup_store`)} AS "storePointsBalance" FROM "Customer" c WHERE c.id = ${values[0]}`;
  assert.deepEqual(card.values, [values[0]]);
  assert.match(card.text, /l.customer_id = c.id/);
  assert.doesNotMatch(card.text, /l\.note|store_name|\bUPDATE\b|\bINSERT\b/i);
});

test('查不到合作店家不顯示全帳餘額，查詢出錯也不能當成零點', async () => {
  let calls = 0;
  let rows: unknown[] = [];
  const db = { $queryRaw: async () => { calls++; return rows; } } as unknown as Pick<Prisma.TransactionClient, '$queryRaw'>;
  assert.equal(await getStorePointsBalance(db, 'm', ' ', null), 0);
  assert.equal(calls, 0);
  assert.equal(await getMemberStorePointsBalance(db, 'missing'), 0);
  assert.equal(await resolveMemberPointsStore(db, 'missing'), null);
  rows = [{ storeKey: null, storeId: 'stale' }];
  assert.equal(await resolveMemberPointsStore(db, 'm'), null);
  for (const invalid of [-1, 0.1, null, undefined, '10']) {
    rows = [{ pointsBalance: invalid }];
    await assert.rejects(getStorePointsBalance(db, 'm', 's'), /無法確認本店點數/);
  }
  rows = [{ pointsBalance: 3 }];
  assert.equal(await getStorePointsBalance(db, 'm', null, 's'), 3);
  assert.equal(await getMemberStorePointsBalance(db, 'm'), 3);
});

test('人工調整或一般獎勵只標記原流水與門市，不取用人工備註', async () => {
  const writes: unknown[] = [];
  const tx = { statusAuditLog: { create: async (args: unknown) => writes.push(args) } } as unknown as
    Pick<Prisma.TransactionClient, 'statusAuditLog'>;
  await assert.rejects(recordStorePointsAttribution(tx, ' ', 's'));
  await assert.rejects(recordStorePointsAttribution(tx, 'p', ' '));
  await recordStorePointsAttribution(tx, 'p', 's');
  assert.deepEqual(writes, [{ data: {
    entityType: 'member_points_ledger', entityId: 'p', newStatus: 'store:v1:s', actorType: 'system',
  } }]);
});
