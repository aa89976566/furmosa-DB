import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { prisma } from '@/lib/prisma';
import { listCouponsForCustomer } from '@/lib/coupons/service';
import { REFILL_PAID_OPEN_STATUSES } from '@/lib/refill/constants';
import { readLinePointsCard } from '../member-context';
import { memberEntryMessages } from '../member-entry';

test('同一份會員卡與點數資料只查一次，無統計不顯示為零', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const row = {
    id: 'm', name: '合成會員', customerId: 'offline', storeId: 'a', storeName: '合成店',
    pointsBalance: 13, storePointsBalance: 13, jarsDeposited: 4, availableCouponCount: 2, pendingPreorderCount: 3,
  };
  let rows: Partial<typeof row>[] = [row];
  const read = t.mock.method(prisma, '$queryRaw', async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = parts.join('');
    assert.equal(args.length, 2);
    assert.equal(args[1], 'offline');
    assert.match((args[0] as { sql: string }).sql, /c\.store_id[\s\S]*c\.signup_store/);
    assert.match(sql, /g\.user_id = c\.id AND g\.status = 'available'/);
    assert.match(sql, /g\.expires_at >= date_trunc\('milliseconds'/);
    assert.match(sql, /r\.customer_id = c\.id/);
    const open = sql.match(/r\.status IN \(([^)]+)\)/)?.[1];
    assert.deepEqual(open?.replaceAll("'", '').split(', '), REFILL_PAID_OPEN_STATUSES);
    return rows;
  });
  const summary = await readLinePointsCard('offline');
  assert.equal(summary.pendingPreorderCount, 3);
  for (const intent of ['profile', 'savings'] as const) {
    const text = JSON.stringify(await memberEntryMessages(summary.member, intent, { points: summary }));
    assert.match(text, /13/);
    assert.match(text, /可用折價券.{0,8}2/);
    if (intent === 'profile') {
      assert.match(text, /待領取.{0,10}3 筆/);
      assert.equal(text.match(/"label":"點數折價券"/g)?.length, 1, '不要再從快捷列重複顯示點數按鈕');
    }
  }
  assert.equal(read.mock.callCount(), 1);
  for (const n of [0, 1, 2, 9, 10, 13]) {
    rows = [{ ...row, pointsBalance: n, storePointsBalance: n }];
    const snapshot = await readLinePointsCard('offline');
    for (const intent of ['profile', 'savings'] as const) {
      const cards = await memberEntryMessages(snapshot.member, intent, { points: snapshot });
      assert.equal(cards.length, 1);
      const text = JSON.stringify(cards);
      assert.ok(text.includes(`本店目前點數：${n} 點`));
      assert.ok(text.includes(`全部點數：${n} 點`));
      if (n === 2) assert.match(text, /再集 8 點即可兌換 NT\$200 店家折價券/);
      assert.ok(text.includes('可用折價券：2 張'));
      assert.ok(text.includes(n < 10 ? `再集 ${10 - n} 點` : `目前可兌 1 張，兌換後下張進度 ${n - 10}/10`));
      assert.equal(text.includes('jd=cp_groom'), intent === 'savings' && n >= 10);
      assert.doesNotMatch(text, /後台|正在查詢|系統會自動確認|offline/);
    }
  }
  rows = [{ ...row, storePointsBalance: 3 }];
  const moved = await readLinePointsCard('offline');
  for (const intent of ['profile', 'savings'] as const) {
    const text = JSON.stringify(await memberEntryMessages(moved.member, intent, { points: moved }));
    assert.match(text, /本店目前點數：3/);
    assert.match(text, /全部點數：13 點/);
    assert.match(text, /再集 7 點/);
    assert.doesNotMatch(text, /jd=cp_groom|目前可兌/);
  }
  rows = [{ ...row, storePointsBalance: undefined }];
  await assert.rejects(readLinePointsCard('offline'), /Incomplete/);
  rows = [{ ...row, availableCouponCount: undefined, pendingPreorderCount: undefined }];
  const unknown = await readLinePointsCard('offline');
  assert.equal(unknown.availableCouponCount, undefined);
  assert.equal(unknown.pendingPreorderCount, undefined);
  for (const intent of ['profile', 'savings'] as const) {
    const text = JSON.stringify(await memberEntryMessages(unknown.member, intent, { points: unknown }));
    assert.doesNotMatch(text, /可用折價券.{0,8}0 張|待領取.{0,8}0 筆/);
  }
  rows = [{ ...row, availableCouponCount: 0, pendingPreorderCount: 0 }];
  const zero = await readLinePointsCard('offline');
  const text = JSON.stringify(await memberEntryMessages(zero.member, 'savings', { points: zero }));
  assert.match(text, /可用折價券.{0,8}0 張/);
  rows = [{ ...row, pointsBalance: undefined }];
  await assert.rejects(readLinePointsCard('offline'), /Incomplete/);
  rows = [row, row];
  await assert.rejects(readLinePointsCard('offline'), /Ambiguous/);
  rows = [{ ...row, id: 'replacement' }];
  const changed = await memberEntryMessages(summary.member, 'profile');
  assert.match(JSON.stringify(changed), /重新查詢/);
});

const enabled = process.env.RF_ISOLATED_SIGNUP_TEST === '1' &&
  process.env.CI === 'true' && process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('隔離資料庫：可用券與原清單一致，待領取限本人已付款未交付的換罐', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = process.env.DATABASE_URL;
  assert.ok(url && URL.canParse(url) && url === process.env.DIRECT_URL);
  const target = new URL(url);
  assert.ok(target.protocol === 'postgresql:' && target.hostname === '127.0.0.1' &&
    target.username === 'ci' && target.pathname === '/ci' && !target.search && !target.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const uid = randomUUID();
  const merchant = await prisma.merchant.create({ data: { merchantId: uid, name: '合成店' } });
  const ids: string[] = [];
  t.after(async () => {
    const where = { customerId: { in: ids } };
    await prisma.refillOrder.deleteMany({ where });
    await prisma.groomingCoupon.deleteMany({ where });
    await prisma.customer.deleteMany({ where: { id: { in: ids } } });
    await prisma.merchant.delete({ where: { id: merchant.id } });
    await prisma.$disconnect();
  });
  for (const lineUserId of [uid, randomUUID()]) {
    const { id } = await prisma.customer.create({ data: { lineUserId, customerId: randomUUID(), name: '合成會員' } });
    ids.push(id);
    await prisma.groomingCoupon.createMany({ data: ['available', 'available', 'expired', 'redeemed'].map((status, i) => ({
      customerId: id, storeId: merchant.id, storeName: '合成店', couponCode: randomUUID(), status,
      pointsUsed: 10, expiresAt: new Date(Date.now() + (i === 1 ? -86400000 : 86400000)),
    })) });
    const statuses = [...REFILL_PAID_OPEN_STATUSES, 'draft', 'payment_pending', 'payment_failed', 'completed', 'expired', 'cancelled'];
    await prisma.refillOrder.createMany({ data: statuses.map(status => ({
      customerId: id, merchantId: merchant.id, orderType: 'first', baseAmount: 129, totalAmount: 129, status,
    })) });
  }
  const card = await readLinePointsCard(uid);
  const coupons = await listCouponsForCustomer(ids[0], { readOnly: true });
  assert.equal(card.availableCouponCount, 1);
  assert.equal(card.availableCouponCount, coupons.available.length);
  assert.equal(card.pendingPreorderCount, REFILL_PAID_OPEN_STATUSES.length);
  assert.equal(await prisma.groomingCoupon.count({ where: { customerId: ids[0], status: 'available' } }), 2);
});
