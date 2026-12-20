import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { prisma } from '@/lib/prisma';
import { loadStoreLedger } from '@/lib/pos/load-store-ledger';
import { toLedgerEntryView } from '@/lib/pos/store-ledger';

const at = new Date('2032-01-31T15:59:59Z');
const next = new Date('2032-01-31T16:00:00Z');
const merchant = { id: 'm', merchantId: 'MER-CI', name: '合成店家', city: null, phone: null, address: null, contactName: null };
const buyer = { id: 'a', name: '合成會員' };
const ticket = {
  id: 'ticket', customer: buyer, customerId: buyer.id, storeId: 'mer_ci',
  couponCode: 'FURMOSA-1234', redeemedAt: at, discountAmount: 250,
};
const mirror = {
  id: 'reward', customer: buyer, customerId: buyer.id, couponCode: '  furmosa-1234 ',
  usedAt: at, reward: { couponFaceValue: 250 },
};

function fixture(t: TestContext, name = merchant.name) {
  function replace(model: object, key: string, fn: (args: any) => Promise<unknown>) {
    const target = model as Record<string, unknown>;
    const original = target[key];
    target[key] = fn;
    t.after(() => { target[key] = original; });
  }
  const rows = { coupons: [ticket], rewards: [mirror], locked: false, unavailable: false, cash: false };
  replace(prisma.store, 'findUnique', async () => ({ id: 's', slug: 'mer_ci', name }));
  replace(prisma.store, 'findMany', async () => [{ id: 's2', slug: 'mer_other' }]);
  replace(prisma.merchant, 'findMany', async () => [{ id: 'm2', merchantId: 'MER-OTHER' }]);
  replace(prisma.refillOrder, 'findMany', async () => rows.cash ? [{
    id: 'refill-cash', status: 'completed', orderType: 'exchange', createdAt: at, paidAt: at,
    customer: buyer, customerId: buyer.id, payments: [{
      id: 'cash', purpose: 'extra_topup', provider: 'cash', amount: 30, status: 'paid', createdAt: at, paidAt: at,
    }],
  }] : []);
  for (const model of [prisma.restockRequest, prisma.merchantStockTxn]) {
    replace(model, 'findMany', async () => []);
  }
  replace(prisma.groomingCoupon, 'findMany', async ({ where }) => {
    assert.equal(where.status, 'redeemed');
    return rows.coupons.filter(c => where.redeemedAt.gte <= c.redeemedAt && c.redeemedAt <= where.redeemedAt.lte);
  });
  replace(prisma.rewardRedemption, 'findMany', async ({ where }) => {
    assert.equal(where.partnerMerchantId, merchant.id);
    assert.equal(where.couponStatus, 'used');
    return rows.rewards.filter(c => where.usedAt.gte <= c.usedAt && c.usedAt <= where.usedAt.lte);
  });
  replace(prisma.settlementSourceItem, 'findMany', async ({ where }) => {
    assert.equal(where.merchantId, merchant.id);
    assert.equal(where.voidedAt, null);
    const key = rows.cash ? 'store_collection:cash' : 'coupon:furmosa-1234';
    assert.deepEqual(where.sourceKey.in, [key]);
    if (rows.unavailable) throw Object.assign(new Error('missing fixture table'), { code: 'P2021' });
    return rows.locked ? [{ sourceKey: key }] : [];
  });
  const read = (stamp = at) => loadStoreLedger({
    merchantId: merchant.id, periodStart: stamp, periodEnd: stamp,
  }, Promise.resolve({ ...merchant, name }));
  return { rows, read };
}

test('已列入結算或無法確認鎖定時，POS 不再顯示店家應繳回現金', async t => {
  const { rows, read } = fixture(t);
  Object.assign(rows, { cash: true, coupons: [], rewards: [] });
  assert.equal((await read()).summary.storeCollections, 30);
  rows.locked = true;
  const locked = await read();
  assert.equal(locked.sources.length, 0);
  assert.equal(locked.summary.storeCollections, 0);
  assert.match(locked.entries[0].remark!, /已列入結算/);
  assert.equal(toLedgerEntryView(locked.entries[0]).fundDirectionLabel, '暫不列入結算');
  rows.unavailable = true;
  const missing = await read();
  assert.deepEqual(missing.sources, []);
  assert.equal(missing.lockedSourceCount, 0);
  assert.equal(toLedgerEntryView(missing.entries[0]).fundDirectionLabel, '暫不列入結算');
  assert.equal(missing.summary.storeCollections, 0);
  assert.match(missing.entries[0].remark!, /待核對/);
});

test('POS 與結算按相同券號去重，沿用原券 250 元，不從店名推算', async t => {
  const { read } = fixture(t);
  const result = await read();
  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.entries.map(e => [e.sourceId, e.amount, e.couponCode]), [['ticket', 250, ticket.couponCode]]);
  assert.equal(result.summary.couponSubsidy, 250);
  assert.equal(result.pending.length, 0);
});

test('豬窩 POS 顯示新券 10 點換 200，已核銷的歷史券仍按原票面 250 列帳', async t => {
  const { read } = fixture(t, '豬窩 板橋店');
  const result = await read();
  assert.deepEqual(result.rewardPolicy, { points: 10, discountAmount: 200, tier: 'standard_200' });
  assert.deepEqual(result.entries.map(row => row.amount), [250]);
  assert.equal(result.summary.couponSubsidy, 250);
});

test('月底已列入結算，隔月同券異寫不重列，撤銷解鎖後才可再計', async t => {
  const { rows, read } = fixture(t);
  rows.rewards = [{ ...mirror, usedAt: next }];
  const first = await read(at);
  assert.equal(first.summary.couponSubsidy, 250);
  rows.locked = true;
  const second = await read(next);
  assert.equal(second.sources.length, 0);
  assert.equal(second.lockedSourceCount, 1);
  assert.equal(second.summary.couponSubsidy, 0);
  assert.equal(second.entries[0].settlementStatus, 'EXCLUDED');
  assert.match(second.entries[0].remark!, /已列入結算/);
  assert.equal(toLedgerEntryView(second.entries[0]).fundDirectionLabel, '暫不列入結算');
  rows.locked = false;
  const reopened = await read(next);
  assert.equal(reopened.summary.couponSubsidy, 250);
  assert.equal(reopened.sources[0].sourceKey, first.sources[0].sourceKey);
  rows.unavailable = true;
  const uncertain = await read(next);
  assert.equal(uncertain.lockStateAvailable, false);
  assert.deepEqual(uncertain.sources, []);
  assert.equal(uncertain.lockedSourceCount, 0);
  assert.equal(toLedgerEntryView(uncertain.entries[0]).fundDirectionLabel, '暫不列入結算');
  assert.equal(uncertain.summary.couponSubsidy, 0);
  assert.match(uncertain.entries[0].remark!, /待核對/);
});

test('同名他店券不進本店待確認，若有本店鏡像仍暫停認列', async t => {
  const { rows, read } = fixture(t);
  for (const storeId of ['mer_other', 's2', 'm2', 'MER-OTHER']) {
    rows.coupons = [{ ...ticket, storeId }];
    rows.rewards = [];
    const empty = await read();
    assert.deepEqual([empty.pending, empty.entries, empty.sources], [[], [], []]);
    rows.rewards = [mirror];
    const conflict = await read();
    assert.deepEqual(conflict.pending.map(p => p.reason), ['COUPON_MIRROR_AMBIGUOUS']);
    assert.ok(conflict.pending.every(p => p.sourceRef !== ticket.id));
    assert.deepEqual([conflict.sources, conflict.entries, conflict.summary.couponSubsidy], [[], [], 0]);
  }
});

test('同券票面衝突、歸屬不明及券號空白時只列待確認', async t => {
  const { rows, read } = fixture(t);
  rows.rewards = [{ ...mirror, reward: { couponFaceValue: 200 } }];
  for (const reason of ['COUPON_SOURCE_CONFLICT', 'COUPON_STORE_AMBIGUOUS', 'COUPON_CODE_MISSING']) {
    if (reason === 'COUPON_STORE_AMBIGUOUS') rows.coupons = [{ ...ticket, storeId: 'other' }];
    if (reason === 'COUPON_CODE_MISSING') {
      rows.coupons = [];
      rows.rewards = [{ ...mirror, couponCode: ' ' }];
    }
    const result = await read();
    assert.ok(result.pending.some(p => p.reason === reason));
    assert.deepEqual(result.sources, []);
    assert.deepEqual(result.entries, []);
    assert.equal(result.summary.couponSubsidy, 0);
  }
});
