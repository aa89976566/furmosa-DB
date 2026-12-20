import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const enabled = process.env.RF_ISOLATED_COUPON_TEST === '1' &&
  process.env.POS_SETTLEMENT_WRITE_ENABLED === 'true' && process.env.CI === 'true' &&
  process.env.NODE_ENV === 'test' && process.env.APP_ENV === 'test' &&
  process.env.EXTERNAL_EFFECTS_MODE === 'disabled';

test('LINE 同券經 POS 核銷及重讀，新券與歷史券各列一次結算草稿', {
  skip: enabled ? false : 'requires the opt-in disposable coupon CI database and draft writer',
}, async t => {
  const raw = process.env.DATABASE_URL;
  assert.ok(raw && raw === process.env.DIRECT_URL);
  const url = new URL(raw);
  assert.ok(url.protocol === 'postgresql:' && url.hostname === '127.0.0.1' &&
    url.username === 'ci' && url.pathname === '/ci' && !url.search && !url.hash);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected external request'));
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
  const { prisma } = await import('@/lib/prisma');
  t.after(() => prisma.$disconnect());
  assert.deepEqual(await prisma.$queryRaw`SELECT current_database() AS name, current_user::text AS role`,
    [{ name: 'ci', role: 'ci' }]);
  const { recordStorePointsAttribution } = await import('@/lib/jar-exchange/store-points');
  const { merchantToStoreSlug } = await import('@/lib/stores/sync-merchant-stores');
  const { defaultTaipeiMonthRange, taipeiDateInput } = await import('@/lib/taipei-date');
  const key = randomUUID();
  const [a, b] = await Promise.all(['A', 'B'].map(async label => {
    const merchant = await prisma.merchant.create({ data: {
      merchantId: 'CI-' + label + '-' + key, name: '同名店 ' + key,
    } });
    const store = await prisma.store.create({ data: {
      slug: merchantToStoreSlug(merchant.merchantId), name: merchant.name, secretToken: randomUUID(),
    } });
    return { merchant, store };
  }));
  const lineUserId = 'offline-' + key;
  const member = await prisma.customer.create({ data: {
    customerId: lineUserId, lineUserId, name: '合成會員', storeId: a.store.slug, signupStore: a.merchant.id,
  } });
  await prisma.$transaction(async tx => {
    const row = await tx.memberPointsLedger.create({ data: {
      customerId: member.id, sourceType: 'manual_adjustment', pointsChange: 10, balanceAfter: 10,
    } });
    await recordStorePointsAttribution(tx, row.id, a.store.id);
  });

  // Only actor identity and outbound LINE replies are simulated. No live HTTP or POS sessions.
  let actor = a;
  const session = async () => ({ merchantId: actor.merchant.id, username: 'ci-pos' });
  type Reply = { text?: string; contents?: { footer?: { contents: { action: { data: string } }[] } } };
  const replies: Reply[] = [];
  const loader = Module as typeof Module & { _load: (...args: unknown[]) => unknown };
  const original = loader._load.bind(Module);
  const mock = t.mock.method(loader, '_load', (request: unknown, ...args: unknown[]) => {
    if (request === '@/lib/merchant-auth/session') return { getMerchantSessionFromCookies: session };
    if (request === '@/lib/merchant-auth') return { requireMerchantSession: session };
    if (request === '@/lib/line/reply') return {
      replyLineText: async (_: string, text: string) => replies.push({ text }),
      replyLineMessage: async (_: string, messages: Reply[]) => replies.push(...messages),
    };
    return original(request, ...args);
  });
  const load = createRequire(import.meta.url);
  const { handleLinePostback } = load('../../line/postback-actions') as typeof import('../../line/postback-actions');
  const pos = load('@/app/api/merchant/coupons/route') as typeof import('@/app/api/merchant/coupons/route');
  const { confirmStoreSettlementAction } = load('@/app/pos/settle/actions') as typeof import('@/app/pos/settle/actions');
  mock.mock.restore();
  const { loadStoreLedgerPageData } = await import('@/lib/pos/load-store-ledger');
  const { listStoreRedemptionDetails } = await import('@/lib/coupons/service');

  await handleLinePostback('offline', lineUserId, 'jd=cp_groom');
  const confirm = replies.at(-1)?.contents?.footer?.contents[0].action.data;
  assert.ok(confirm && confirm.startsWith('jd=cp_groom_ok&rev='));
  replies.length = 0;
  await handleLinePostback('offline', lineUserId, confirm);
  const issued = await prisma.groomingCoupon.findFirstOrThrow({ where: { customerId: member.id } });
  assert.ok(JSON.stringify(replies).includes(issued.couponCode));
  assert.equal(issued.discountAmount, 200);
  const historic = await prisma.groomingCoupon.create({ data: {
    customerId: member.id, couponCode: 'CI-' + key.toUpperCase(), storeId: a.store.slug,
    storeName: '原店舊名', discountAmount: 250, type: 'grooming_250', pointsUsed: 10,
    expiresAt: issued.expiresAt,
  } });
  const history = async () => {
    const result = await pos.GET();
    assert.equal(result.status, 200);
    const { rows } = await result.json();
    return rows.map((r: typeof issued) => [r.couponCode, r.discountAmount, r.redeemedBy]).sort();
  };
  assert.deepEqual(await history(), []);
  for (const { couponCode, discountAmount } of [issued, historic]) {
    const post = (action: 'verify' | 'redeem', expectedDiscountAmount?: number) =>
      pos.POST(new Request('https://pos.example.test/api/merchant/coupons', {
        method: 'POST', body: JSON.stringify({ action, couponCode, expectedDiscountAmount }),
      }));
    actor = b;
    assert.equal((await post('verify')).status, 409);
    assert.equal((await post('redeem', discountAmount)).status, 409);
    actor = a;
    const checked = await (await post('verify')).json();
    assert.deepEqual([checked.coupon.couponCode, checked.coupon.discountAmount], [couponCode, discountAmount]);
    assert.equal((await post('redeem', discountAmount + 1)).status, 409);
    const attempts = await Promise.all([post('redeem', discountAmount), post('redeem', discountAmount)]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  }
  const expected = [issued, historic].map(c => [c.couponCode, c.discountAmount, 'ci-pos']).sort();
  assert.deepEqual(await history(), expected);
  assert.deepEqual(await history(), expected);
  actor = b;
  assert.deepEqual(await history(), []);
  actor = a;
  const { start, end } = defaultTaipeiMonthRange();
  const report = async () => (await listStoreRedemptionDetails({
    storeId: a.store.slug, redeemedFrom: start, redeemedTo: end,
  })).map(r => [r.couponCode, r.discountAmount]).sort();
  assert.deepEqual(await report(), expected.map(r => r.slice(0, 2)));
  const page = (store: typeof a) => loadStoreLedgerPageData({
    merchantId: store.merchant.id, periodStart: start, periodEnd: end,
  });
  assert.equal((await page(b)).preview.sourceCount, 0);
  const { preview, persistAvailable } = await page(a);
  assert.ok(persistAvailable);
  assert.deepEqual([preview.sourceCount, preview.rewardPayout, preview.netPayableTwd], [2, 450, -450]);
  const method = preview.methods[0];
  const save = () => confirmStoreSettlementAction({
    from: taipeiDateInput(start), to: taipeiDateInput(end), paymentMethod: method.method,
    preview: { sourceKeysDigest: preview.sourceKeysDigest, amountsDigest: preview.amountsDigest,
      idempotencyKey: method.idempotencyKey, payloadFingerprint: method.payloadFingerprint },
  });
  const first = await save();
  assert.ok(first.ok && !first.duplicate && first.status === 'draft' && first.paidAt === null);
  const second = await save();
  assert.ok(second.ok && second.duplicate && second.settlementNo === first.settlementNo);
  const locks = await prisma.settlementSourceItem.findMany({ where: { merchantId: a.merchant.id, voidedAt: null } });
  assert.equal(new Set(locks.map(r => r.settlementId)).size, 1);
  assert.deepEqual(locks.map(r => [r.sourceKey, r.originalAmount]).sort(),
    [issued, historic].map(r => ['coupon:' + r.couponCode.toLowerCase(), r.discountAmount]).sort());
  const reread = await page(a);
  assert.deepEqual([reread.preview.lockedSourceCount, reread.preview.sourceCount, reread.preview.rewardPayout], [2, 0, 0]);
  assert.deepEqual(await history(), expected);
  assert.deepEqual(await report(), expected.map(r => r.slice(0, 2)));
  const debits = await prisma.memberPointsLedger.findMany({ where: { customerId: member.id, pointsChange: { lt: 0 } } });
  assert.deepEqual(debits.map(r => [r.sourceRefId, r.pointsChange]), [[issued.id, -10]]);
});
