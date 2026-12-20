import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const enabled = process.env.CI === 'true' && process.env.NODE_ENV === 'test' &&
  process.env.APP_ENV === 'test' && process.env.EXTERNAL_EFFECTS_MODE === 'disabled' &&
  process.env.RF_ISOLATED_COUPON_TEST === '1';

test('新券的原店識別與扣點保護', {
  skip: enabled ? false : 'requires the opt-in disposable CI database',
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const { prisma } = await import('@/lib/prisma');
  const { recordStorePointsAttribution } = await import('@/lib/jar-exchange/store-points');
  const { couponOfferRevision, redeemGroomingCouponForCustomer, confirmCouponRedemptionAtStore,
    listStoreRedemptionDetails, verifyCouponAtStore } =
    await import('@/lib/coupons/service');
  t.after(() => prisma.$disconnect());
  const key = randomUUID();
  const { resolveCouponStoreForMerchant } = await import('@/lib/coupons/merchant-store-access');
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');
  const { loadStoreLedger } = await import('@/lib/pos/load-store-ledger');
  await t.test('同名商家不共用門市，舊名稱也不能指到另一店的門市代碼', async () => {
    const name = 'CI-legacy-' + key;
    const [owner, visitor] = await Promise.all(['owner', 'visitor'].map(tag => prisma.merchant.create({
      data: { merchantId: tag + '-' + key, name, status: 'active' },
    })));
    const store = await prisma.store.create({ data: {
      slug: merchantToStoreSlug(owner.merchantId), name, secretToken: 'ci-legacy-' + key,
    } });
    assert.equal((await resolveCouponStoreForMerchant(owner.id))?.storeSlug, store.slug);
    assert.equal(await resolveCouponStoreForMerchant(visitor.id), null);
    const { requireRefillPreorderStore } = await import('@/lib/refill/stock-holds');
    await assert.rejects(requireRefillPreorderStore(visitor.id), { code: 'STORE_NOT_READY' });
    await prisma.merchant.update({ where: { id: owner.id }, data: { name: name + '-renamed', status: 'inactive' } });
    assert.equal(await resolveCouponStoreForMerchant(visitor.id), null);
    assert.equal(await resolveCouponStoreForMerchant(owner.id), null);
    // 保留舊門市一對一、尚無代碼對應的路徑。
    const legacy = await prisma.store.create({ data: {
      slug: 'legacy-' + key, name: name + '-unique', secretToken: 'ci-unique-' + key,
    } });
    await prisma.merchant.update({ where: { id: visitor.id }, data: { name: legacy.name } });
    assert.equal((await resolveCouponStoreForMerchant(visitor.id))?.storeSlug, legacy.slug);
    await prisma.merchant.create({ data: {
      merchantId: 'old-' + key, name: legacy.name.toUpperCase(), status: 'inactive',
    } });
    assert.equal(await resolveCouponStoreForMerchant(visitor.id), null);
  });
  const [a, b] = await Promise.all(['A', 'B'].map(async name => {
    const m = await prisma.merchant.create({
      data: { merchantId: 'CI-' + name + '-' + key, name: 'CI 同名核銷店', status: 'active' },
    });
    const store = await prisma.store.create({
      data: { slug: merchantToStoreSlug(m.merchantId), name: m.name, secretToken: 'ci-' + name + key },
    });
    const pos = await resolveCouponStoreForMerchant(m.id);
    assert.ok(pos && pos.storeSlug === store.slug);
    return { m, store, pos };
  }));
  let expectedOffset = 0;
  const cases: [string, string, string?, boolean?][] = [
    ['Store.slug', a.store.slug], ['Store.id', a.store.id],
    ['Merchant.id', a.m.id], ['Merchant.merchantId', a.m.merchantId],
    ['雙欄同店', a.store.id, a.m.id],
    ['雙欄異店', a.store.slug, b.store.id, true],
    ['單欄無效', a.m.id, 'ci-unknown-' + key, true],
    ['unknown', 'ci-unknown-' + key, undefined, true],
  ];
  for (const [label, raw, secondary, blocked] of cases) {
    await t.test('同一間店的發券、核銷與月結 ' + label, async () => {
      const member = await prisma.customer.create({ data: {
        customerId: 'ci-' + key + label, name: 'CI 合成會員', storeId: raw, signupStore: secondary, storeName: '舊店名',
      } });
      const opening = await prisma.memberPointsLedger.create({ data: {
        customerId: member.id, sourceType: 'manual_adjustment', balanceAfter: 10, pointsChange: 10,
        createdAt: new Date(Date.now() - 60000),
      } });
      await recordStorePointsAttribution(prisma, opening.id, a.store.id);
      const revision = couponOfferRevision({ ...a.store, revisionKey: raw }, opening.id);
      // 不明編號即使由不帶 LINE 確認碼的其他服務發起也須拒絕。
      const result = await redeemGroomingCouponForCustomer(member.id, blocked ? undefined : revision);
      const debit = await prisma.memberPointsLedger.count({ where: { customerId: member.id, pointsChange: -10 } });
      const tickets = await prisma.groomingCoupon.findMany({ where: { customerId: member.id } });
      if (blocked) {
        assert.deepEqual([result.ok, debit, tickets.length], [false, 0, 0]);
        return;
      }
      assert.ok(result.ok);
      assert.deepEqual([debit, tickets.length, result.coupon.storeId], [1, 1, a.store.slug]);
      assert.equal(result.coupon.storeName, a.store.name);
      const code = result.coupon.couponCode;
      assert.equal((await verifyCouponAtStore(code, b.pos.storeSlug)).ok, false);
      assert.equal((await verifyCouponAtStore(code, a.pos.storeSlug)).ok, true);
      const stamp = new Date(Date.now() + expectedOffset++ * 60_000);
      const claim = () => confirmCouponRedemptionAtStore(code, a.pos.storeSlug, 'POS', stamp);
      const attempts = await Promise.all([claim(), claim()]);
      assert.equal(attempts.filter(x => x.ok).length, 1);
      const read = (m: typeof a.m) => loadStoreLedger(
        { merchantId: m.id, periodStart: stamp, periodEnd: stamp }, Promise.resolve(m),
      );
      const other = await read(b.m);
      assert.deepEqual([(await read(a.m)).summary.couponSubsidy, (await read(a.m)).summary.couponSubsidy,
        other.summary.couponSubsidy], [200, 200, 0]);
      assert.deepEqual([other.entries, other.sources, other.pending], [[], [], []]);
      const after = await prisma.customer.findUniqueOrThrow({ where: { id: member.id } });
      assert.equal(after.storeId, raw);
    });
  }
  await t.test('會員綁定改變，舊確認不能向另一家店發券', async () => {
    const member = await prisma.customer.create({ data: {
      customerId: 'stale-' + key, name: 'CI 會員', signupStore: a.store.slug, storeName: a.store.name,
    } });
    const opening = await prisma.memberPointsLedger.create({ data: {
      customerId: member.id, sourceType: 'manual_adjustment', balanceAfter: 10, pointsChange: 10,
    } });
    await recordStorePointsAttribution(prisma, opening.id, a.store.id);
    const old = couponOfferRevision({ ...a.store, revisionKey: a.store.slug }, opening.id);
    await prisma.customer.update({ where: { id: member.id }, data: { signupStore: b.store.slug } });
    assert.equal((await redeemGroomingCouponForCustomer(member.id, old)).ok, false);
    assert.equal(await prisma.groomingCoupon.count({ where: { customerId: member.id } }), 0);
    assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: member.id } }), 1);
  });
  await t.test('轉店後只扣本店點數，併發發券不能借用另一店餘額或未歸屬舊點', async () => {
    const { appendPointsLedger, getPointsBalance, InsufficientPointsError } = await import('@/lib/jar-exchange/points');
    const { getStorePointsBalance, resolveMemberPointsStore } = await import('@/lib/jar-exchange/store-points');
    const { redeemRewardForCustomer } = await import('@/lib/jar-exchange/redeem-reward');
    const { id: customerId } = await prisma.customer.create({ data: {
      customerId: 'transfer-' + key, name: 'CI 轉店會員', storeId: a.store.slug, signupStore: a.m.id,
    } });
    const old = await prisma.memberPointsLedger.create({ data: {
      customerId, sourceType: 'manual_adjustment', pointsChange: 17, balanceAfter: 17,
      note: '歷史無歸屬', createdAt: new Date(Date.now() - 60000),
    } });
    const adjust = (pointsChange: number) => prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${customerId} FOR UPDATE`;
      const binding = await resolveMemberPointsStore(tx, customerId);
      assert.ok(binding);
      return appendPointsLedger(tx, {
        customerId, storeKey: binding.storeKey, sourceType: 'manual_adjustment',
        pointsChange, sourceRefId: randomUUID(), note: 'CI 人工調整',
      });
    });
    const balances = () => Promise.all([
      getStorePointsBalance(prisma, customerId, a.store.id),
      getStorePointsBalance(prisma, customerId, b.store.id),
      getPointsBalance(prisma, customerId),
    ]);
    const first = await adjust(12);
    assert.deepEqual([first.storeBalanceBefore, first.storeBalanceAfter, first.balanceAfter], [0, 12, 29]);
    await prisma.customer.update({ where: { id: customerId }, data: { storeId: b.store.id, signupStore: b.m.merchantId } });
    const nine = await adjust(9);
    assert.deepEqual([nine.storeBalanceBefore, nine.storeBalanceAfter, nine.balanceAfter], [0, 9, 38]);
    await assert.rejects(adjust(-10), InsufficientPointsError);
    const claim = () => redeemGroomingCouponForCustomer(customerId);
    assert.equal((await claim()).ok, false);
    const gift = await prisma.rewardCatalog.create({ data: {
      rewardCode: 'CI-' + key, rewardName: 'CI 原店禮品', rewardType: 'gift', partnerMerchantId: a.m.id,
      pointsRequired: 5, couponFaceValue: 80, internalCost: 30,
    } });
    const wrongStore = await redeemRewardForCustomer(customerId, gift.id);
    assert.ok(!wrongStore.ok && wrongStore.status === 422);
    assert.deepEqual(await balances(), [12, 9, 38]);
    await adjust(1);
    const attempts = await Promise.all([claim(), claim()]);
    assert.equal(attempts.filter(x => x.ok).length, 1);
    assert.ok(attempts.some(x => x.ok && x.coupon.storeId === b.store.slug && x.balanceAfter === 0));
    assert.equal(await prisma.groomingCoupon.count({ where: { customerId } }), 1);
    assert.deepEqual(await balances(), [12, 0, 29]);
    await prisma.customer.update({ where: { id: customerId }, data: { storeId: a.m.id, signupStore: a.store.slug } });
    const result = await redeemRewardForCustomer(customerId, gift.id);
    assert.ok(result.ok && result.balanceAfter === 7);
    await prisma.rewardCatalog.update({ where: { id: gift.id }, data: { pointsRequired: -1 } });
    const invalid = await redeemRewardForCustomer(customerId, gift.id);
    assert.ok(!invalid.ok && invalid.status === 422);
    assert.deepEqual(await balances(), [7, 0, 24]);
    assert.deepEqual(await prisma.memberPointsLedger.findUnique({ where: { id: old.id } }), old);
  });
  await t.test('LINE 實際按鈕、收據與兩店核銷報表共用原店及同一張券', async () => {
    const lineUserId = 'offline-' + key;
    const member = await prisma.customer.create({ data: {
      customerId: lineUserId, lineUserId, name: 'CI 會員', signupStore: a.m.id, storeName: '過期店名',
    } });
    const opening = await prisma.memberPointsLedger.create({ data: {
      customerId: member.id, sourceType: 'manual_adjustment', balanceAfter: 20, pointsChange: 20,
      createdAt: new Date(Date.now() - 60000),
    } });
    await recordStorePointsAttribution(prisma, opening.id, a.store.id);
    // 只攔截 LINE 送出訊息，查會員、點數、發券和核銷都使用獨立的合成資料。
    type Reply = { text?: string; contents?: { footer?: { contents: { action: { data: string } }[] } } };
    const replies: Reply[] = [];
    const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
    const original = loader._load.bind(Module);
    const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
      if (request === '@/lib/line/reply') return {
        replyLineText: async (_: string, text: string) => replies.push({ text }),
        replyLineMessage: async (_: string, messages: Reply[]) => replies.push(...messages),
      };
      return original(request, ...args);
    });
    const { handleLinePostback } = createRequire(import.meta.url)('../../line/postback-actions') as
      typeof import('../../line/postback-actions');
    mock.mock.restore();
    const send = async (data: string) => {
      replies.length = 0;
      await handleLinePostback('offline', lineUserId, data);
      return JSON.stringify(replies);
    };
    const button = () => {
      const action = replies.at(-1)?.contents?.footer?.contents[0].action.data;
      assert.ok(action?.startsWith('jd=cp_groom_ok&rev='));
      return action!;
    };
    const preview = await send('jd=cp_groom');
    assert.match(preview, /僅限 CI 同名核銷店/);
    assert.doesNotMatch(preview, /過期店名/);
    const old = button();
    await prisma.store.update({ where: { id: a.store.id }, data: { name: 'CI 更名原店' } });
    assert.match(await send(old), /失效.*僅限 CI 更名原店/);
    assert.equal(await prisma.groomingCoupon.count({ where: { customerId: member.id } }), 0);
    const fresh = button();
    assert.notEqual(fresh, old);
    const receipt = await send(fresh);
    assert.match(receipt, /兌換成功.*200 元.*適用店家：CI 更名原店.*剩餘點數：10 點/);
    assert.match(await send(fresh), /失效/);
    const rows = await prisma.groomingCoupon.findMany({ where: { customerId: member.id } });
    assert.equal(rows.length, 1);
    const [ticket] = rows;
    assert.ok(receipt.includes(ticket.couponCode));
    const stamp = new Date(Date.now() + 10 * 60000);
    const redeem = (slug: string) => confirmCouponRedemptionAtStore(ticket.couponCode, slug, 'POS', stamp);
    assert.equal((await redeem(b.store.slug)).ok, false);
    assert.equal((await redeem(a.store.slug)).ok, true);
    const report = async (storeId: string) => (await listStoreRedemptionDetails({
      storeId, redeemedFrom: stamp, redeemedTo: stamp,
    })).map(row => [row.couponCode, row.discountAmount]);
    assert.deepEqual(await report(a.store.slug), [[ticket.couponCode, 200]]);
    assert.deepEqual(await report(b.store.slug), []);
    await prisma.customer.update({ where: { id: member.id }, data: { storeId: b.store.slug } });
    assert.match(await send('jd=cp_groom'), /原店資料需要核對/);
    assert.equal(await prisma.memberPointsLedger.count({ where: { customerId: member.id, pointsChange: -10 } }), 1);
  });
});
