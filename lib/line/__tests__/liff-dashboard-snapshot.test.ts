import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';
import type { LineMemberCustomer } from '../member-context';

test('LIFF 會員摘要使用單次記憶體 PostgreSQL 查詢', async t => {
  const db = new PGlite();
  t.after(() => db.close());

  // Execute the actual Prisma SQL fragments and parameters. Never create a
  // Prisma connection or send a request to an application database.
  const query = t.mock.fn(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = Prisma.sql(parts, ...args);
    return (await db.query(sql.text, sql.values)).rows;
  });
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const load = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/prisma') return { prisma: { $queryRaw: query } };
    if (request === '@/lib/line/bind-customer') return {};
    return load(request, ...args);
  });
  const { readLineDashboardStats, readLinePointsCard } =
    createRequire(import.meta.url)('../member-context') as typeof import('../member-context');
  mock.mock.restore();

  await db.exec(`
    CREATE TABLE "Customer" (id text PRIMARY KEY, store_id text, signup_store text,
      "customerId" text, "lineUserId" text, name text, "lineDisplay" text, pet_name text, store_name text);
    CREATE TABLE stores (id text PRIMARY KEY, slug text);
    CREATE TABLE "Merchant" (id text PRIMARY KEY, "merchantId" text);
    CREATE TABLE member_points_ledger (id text PRIMARY KEY, customer_id text,
      created_at timestamp, points_change int, balance_after int, source_type text, source_ref_id text);
    CREATE TABLE jar_codes (id text PRIMARY KEY, code text, redeemed_by_customer_id text,
      status text, point_value int, issued_merchant_id text, returned_merchant_id text);
    CREATE TABLE refill_orders (id text, customer_id text, status text, merchant_id text, new_container_serial text);
    CREATE TABLE coupons (id text, user_id text, store_id text, points_used int, status text, expires_at timestamp);
    CREATE TABLE reward_redemptions (customer_id text, coupon_status text);
    CREATE TABLE status_audit_logs (entity_type text, entity_id text, new_status text);

    INSERT INTO "Customer" (id, store_id, signup_store, "customerId", "lineUserId") VALUES
      ('member', 'shop_a', NULL, 'test-member', 'line-member'), ('empty', NULL, NULL, 'empty', 'line-empty');
    INSERT INTO stores VALUES ('a','shop_a'), ('b','shop_b');
    INSERT INTO "Merchant" VALUES ('ma','SHOP-A'), ('mb','SHOP-B');
    INSERT INTO member_points_ledger VALUES
      ('z','member','2026-01-01',5,5,'manual_adjustment',NULL),
      ('a','member','2026-01-02',1,6,'jar_code_redeem','jar-a'),
      ('b','member','2026-01-02',1,7,'jar_code_redeem','jar-b'),
      ('c','other','2026-01-03',99,99,'manual_adjustment',NULL);
    INSERT INTO jar_codes VALUES
      ('jar-a','1','member','used',1,'ma','ma'), ('jar-b','2','member','used',1,'mb','mb'),
      ('jar-c','3','member','issued',1,'ma',NULL), ('jar-d','4','other','used',1,'ma','ma');
    INSERT INTO reward_redemptions VALUES
      ('member','issued'), ('member','used'), ('member','cancelled'), ('other','issued');
    INSERT INTO coupons VALUES
      ('paid','member','shop_b',10,'redeemed','2026-01-01'),
      ('free','member','shop_a',0,'available','2099-01-01'),
      ('unrelated','other','shop_a',10,'redeemed','2026-01-01');
  `);
  const member: LineMemberCustomer = {
    id: 'member', customerId: 'test-member', name: '合成會員', lineDisplay: null, petName: null,
    storeId: 'shop_a', signupStore: null, storeName: null,
  };

  await t.test('同時入帳依帳本 ID 排序，總點數和本店可用點數分開，舊獎勵與新券各計一次', async () => {
    const stats = await readLineDashboardStats(member);
    assert.equal(query.mock.callCount(), 1);
    assert.deepEqual(stats, { pointsBalance: 7, storePointsBalance: 1, jarsDeposited: 2, rewardsRedeemed: 3 });
    const card = await readLinePointsCard('line-member');
    assert.equal(card.pointsBalance, stats.pointsBalance);
    assert.equal(card.storePointsBalance, stats.storePointsBalance);
    assert.equal(card.jarsDeposited, stats.jarsDeposited);
    assert.equal(card.availableCouponCount, 1);
  });

  await t.test('未綁店及無歷史資料可顯示零，查詢過程中改綁必須重查', async () => {
    assert.deepEqual(await readLineDashboardStats({ ...member, id: 'empty', storeId: null }), {
      pointsBalance: 0, storePointsBalance: 0, jarsDeposited: 0, rewardsRedeemed: 0,
    });
    await assert.rejects(readLineDashboardStats({ ...member, storeId: null }), /重新查詢/);
    await assert.rejects(readLineDashboardStats({ ...member, signupStore: 'shop_b' }), /重新查詢/);
  });

  await t.test('新入帳可立即顯示，單有註冊店可讀原店點數，兩店衝突不合併', async () => {
    await db.exec(`
      INSERT INTO member_points_ledger VALUES ('d','member','2026-01-04',10,17,'manual_adjustment',NULL);
      INSERT INTO status_audit_logs VALUES ('member_points_ledger','d','store:v1:a');
    `);
    assert.equal((await readLineDashboardStats(member)).storePointsBalance, 11);
    await db.exec(`UPDATE "Customer" SET signup_store='shop_b' WHERE id='member'`);
    await assert.rejects(readLineDashboardStats(member), /重新查詢/);
    assert.equal((await readLineDashboardStats({ ...member, signupStore: 'shop_b' })).storePointsBalance, 0);
    await db.exec(`UPDATE "Customer" SET store_id=NULL WHERE id='member'`);
    assert.deepEqual(await readLineDashboardStats({ ...member, storeId: null, signupStore: 'shop_b' }), {
      pointsBalance: 17, storePointsBalance: 1, jarsDeposited: 2, rewardsRedeemed: 3,
    });
  });
});
