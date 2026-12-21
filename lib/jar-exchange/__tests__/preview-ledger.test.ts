import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { Prisma } from '@prisma/client';
import { getStorePointsBalance } from '../store-points';

test('獨立 Preview 店家點數核對使用原帳本來源和可用額，不讀其他會員', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  let preview = false;
  let hq = false;
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const load = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/auth') return { getCurrentUser: async () => hq ? { role: 'admin' } : null };
    if (request === '@/lib/refill/pickup-points') return { pickupEntryEnabled: () => preview };
    return load(request, ...args);
  });
  const { readPreviewLedger } = createRequire(import.meta.url)('../preview-ledger') as typeof import('../preview-ledger');
  mock.mock.restore();

  const query = t.mock.fn(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = Prisma.sql(parts, ...args);
    assert.doesNotMatch(sql.text, /\b(update|insert|delete|alter|drop|truncate)\b/i);
    return (await db.query(sql.text, sql.values)).rows;
  });
  const reader = { $queryRaw: query } as unknown as Pick<Prisma.TransactionClient, '$queryRaw'>;
  const customer = { id: 'm', customerId: 'furmosa-9903' };
  const check = () => readPreviewLedger(reader, customer);
  assert.equal(await check(), null);
  preview = true;
  assert.equal(await check(), null);
  hq = true;
  assert.equal(await readPreviewLedger(reader, { ...customer, customerId: 'other' }), null);
  preview = false;
  assert.equal(await check(), null);
  assert.equal(query.mock.callCount(), 0);
  preview = true;

  // Synthetic rows in this process only. No application database connection.
  await db.exec(`
    CREATE TABLE "Customer" (id text, "customerId" text, store_id text, signup_store text);
    CREATE TABLE "Merchant" (id text, "merchantId" text, status text);
    CREATE TABLE stores (id text, slug text);
    CREATE TABLE member_points_ledger (id text, customer_id text, created_at int,
      points_change int, balance_after int, source_type text, source_ref_id text);
    CREATE TABLE refill_orders (id text, customer_id text, merchant_id text, status text,
      paid_at int, completed_at int, delivered_quantity int, new_container_serial text, old_container_serial text);
    CREATE TABLE jar_codes (id text, code text, redeemed_by_customer_id text, status text,
      point_value int, issued_merchant_id text, returned_merchant_id text, issued_at int);
    CREATE TABLE coupons (id text, user_id text, store_id text);
    CREATE TABLE status_audit_logs (entity_type text, entity_id text, new_status text);
    INSERT INTO "Customer" VALUES ('m','furmosa-9903','shop_a','ma');
    INSERT INTO "Merchant" VALUES ('ma','SHOP-A','active'), ('mb','SHOP-B','active');
    INSERT INTO stores VALUES ('a','shop_a'), ('b','shop_b');
    INSERT INTO refill_orders VALUES ('cmxqsytas0002yzwn1p5i4so6','m','ma','completed',1,2,1,'12345678',NULL);
    INSERT INTO jar_codes VALUES ('jar','12345678','m','issued',1,'ma',NULL,2);
    INSERT INTO coupons VALUES ('voucher','m','shop_a');
    INSERT INTO member_points_ledger VALUES
      ('1','m',1,1,1,'jar_code_redeem','jar'), ('2','m',2,10,11,'manual_adjustment',NULL),
      ('3','m',3,-10,1,'grooming_coupon_redemption','voucher'), ('4','other',4,99,99,'manual_adjustment',NULL);
  `);
  const original = { credited: 1, unassigned: 10, manual: 10, coupon: -10, net: -9, held: 0, available: 0, total: 1 };
  assert.deepEqual(await check(), original);
  assert.equal(query.mock.callCount(), 1);
  assert.equal(await getStorePointsBalance(reader, 'm', 'ma'), original.available);
  assert.equal(await readPreviewLedger(reader, { ...customer, id: 'other' }), null);

  await db.exec(`
    INSERT INTO status_audit_logs VALUES ('member_points_ledger','2','store:v1:a');
    INSERT INTO member_points_ledger VALUES ('5','m',5,-1,0,'manual_adjustment',NULL);
  `);
  assert.deepEqual(await check(), { ...original, unassigned: 0, manual: 0, net: 1, held: 1, total: 0 });
  await db.exec(`UPDATE coupons SET store_id='shop_b'`);
  assert.deepEqual(await check(), { ...original, unassigned: 0, manual: 0, coupon: 0, net: 11, held: 1, total: 0 });
  await db.exec(`UPDATE "Customer" SET signup_store='shop_b'`);
  assert.equal(await check(), null);
  await db.exec(`
    UPDATE "Customer" SET signup_store='ma';
    INSERT INTO member_points_ledger VALUES ('6','other',6,1,100,'jar_code_redeem','jar');
  `);
  assert.equal(await check(), null);
  await db.exec(`DELETE FROM member_points_ledger WHERE id = '6'; UPDATE refill_orders SET id='other4so6'`);
  assert.equal(await check(), null);
});
