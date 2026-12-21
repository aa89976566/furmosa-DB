import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import test from 'node:test';

const merchantId = 'merchant_haohao';
type Row = Record<string, unknown>;
function fixture() {
  const state = {
    isolated: true, sessionRole: 'admin', role: 'admin', code: 'MER-0029', active: true,
    modes: ['consignment', 'jar_exchange'], existing: '', sku: '', failLedger: false,
    products: [] as Row[], stocks: [] as Row[], entries: [] as Row[],
  };
  const tx = {
    user: { findUnique: async () => ({ role: state.role }) },
    merchant: { findUnique: async ({ where }: { where: { id: string } }) => {
      assert.equal(where.id, merchantId);
      return {
        merchantId: state.code, name: '好好寵物美容', status: state.active ? 'active' : 'inactive',
        commercialModules: state.modes.map(mode => ({ mode, effectiveFrom: new Date(0), effectiveUntil: null })),
      };
    } },
    product: {
      findMany: async ({ where }: { where: { OR: { name?: { contains: string } }[] } }) =>
        where.OR.some(row => row.name && state.existing.includes(row.name.contains))
          ? [{ name: state.existing, sku: state.sku }] : [],
      createMany: async ({ data }: { data: Row[] }) => state.products.push(...data),
    },
    merchantStock: { createMany: async ({ data }: { data: Row[] }) => state.stocks.push(...data) },
    merchantStockTxn: {
      count: async () => state.entries.length,
      findFirst: async () => null,
      createMany: async ({ data }: { data: Row[] }) => {
        if (state.failLedger) throw new Error('transaction interrupted');
        state.entries.push(...data);
      },
    },
  };
  const db = { ...tx, async $transaction(run: (client: typeof tx) => Promise<string>, options: object) {
    assert.deepEqual(options, { isolationLevel: 'Serializable', maxWait: 10_000, timeout: 20_000 });
    const snapshot = structuredClone(state);
    try { return await run(tx); }
    catch (error) { Object.assign(state, snapshot); throw error; }
  } };
  return { state, db };
}

let f = fixture();
const loader = Module as typeof Module & { _load: (...args: any[]) => any };
const original = loader._load;
loader._load = function (request, ...rest) {
  if (request === '@/lib/auth') return { getCurrentUser: async () =>
    f.state.sessionRole ? { userId: 'hq-actor', role: f.state.sessionRole } : null };
  if (request === '@/lib/prisma') return { get prisma() { return f.db; } };
  if (request === '@/lib/refill/preview-payment-reconciliation') return { isIsolatedPreview: () => f.state.isolated };
  return original.call(this, request, ...rest);
};
const { haohaoCountStatus, confirmHaohaoCount } =
  createRequire(import.meta.url)('../merchants/haohao-preview-count') as typeof import('../merchants/haohao-preview-count');
loader._load = original;
const form = new FormData();
form.set('confirm', 'count-six');

const originalNow = Date.now;
test.beforeEach(() => { Date.now = () => Date.UTC(2026, 11, 21, 0, 25); });
test.afterEach(() => { Date.now = originalNow; });

test('the inventory action is closed while payments are enabled and after the count window', async () => {
  f = fixture();
  const flag = process.env.ECPAY_PREVIEW_STAGE_ENABLED;
  try {
    process.env.ECPAY_PREVIEW_STAGE_ENABLED = 'true';
    assert.equal(await confirmHaohaoCount(merchantId, form), 'hidden');
    process.env.ECPAY_PREVIEW_STAGE_ENABLED = 'false';
    Date.now = () => Date.UTC(2026, 11, 21, 1, 15);
    assert.equal(await confirmHaohaoCount(merchantId, form), 'hidden');
    assert.equal(f.state.products.length, 0);
  } finally {
    if (flag === undefined) delete process.env.ECPAY_PREVIEW_STAGE_ENABLED;
    else process.env.ECPAY_PREVIEW_STAGE_ENABLED = flag;
  }
});

test('only the isolated Preview HQ admin can confirm this store after both modules are active', async () => {
  for (const change of [
    { isolated: false }, { sessionRole: '' }, { sessionRole: 'staff' }, { role: 'warehouse' },
    { code: 'MER-0001' }, { active: false }, { modes: ['consignment'] }, { modes: ['jar_exchange'] },
    { existing: '柳葉魚凍乾' }, { existing: '原味雞霸' },
  ]) {
    f = fixture();
    assert.equal(await haohaoCountStatus(merchantId), 'ready');
    Object.assign(f.state, change);
    assert.notEqual(await confirmHaohaoCount(merchantId, form), 'done');
    assert.equal(f.state.products.length, 0);
  }
  f = fixture();
  assert.equal(await confirmHaohaoCount('merchant_other', form), 'hidden');
  assert.equal(await confirmHaohaoCount(merchantId, new FormData()), 'hidden');
  assert.equal(f.state.products.length, 0);
});

test('only the unrelated PDF fixture with both its exact name and SKU is excluded', async () => {
  f = fixture();
  f.state.existing = 'PR552-PDF-20261101 雞霸驗收';
  assert.equal(await haohaoCountStatus(merchantId), 'conflict');
  f.state.sku = 'FUR-0041';
  assert.equal(await haohaoCountStatus(merchantId), 'ready');
  f.state.existing = '原味雞霸';
  assert.equal(await haohaoCountStatus(merchantId), 'conflict');
});

test('six fixed inactive items, one count each, no settlement or repeat writes', async () => {
  f = fixture();
  assert.equal(await confirmHaohaoCount(merchantId, form), 'done');
  assert.equal(await haohaoCountStatus(merchantId), 'done');
  assert.equal(await confirmHaohaoCount(merchantId, form), 'done');
  const { products, stocks, entries } = f.state;
  assert.deepEqual(products.map(p => p.name), ['雞排', '柳葉魚', '丁香魚', '吻仔魚', '鴨肺', '豬耳朵']);
  assert.equal(stocks.length, 6);
  assert.equal(entries.length, 6);
  assert.equal(new Set(products.map(row => row.sku)).size, 6);
  assert.equal(new Set(entries.map(row => row.txnNumber)).size, 6);
  for (const [i, product] of products.entries()) {
    assert.equal(product.status, 'inactive');
    assert.equal(product.consignmentEnabled, false);
    assert.equal(product.jarExchangeEnabled, false);
    assert.equal(product.wholesaleEnabled, false);
    assert.deepEqual(stocks[i], {
      merchantId, productId: product.id, quantity: 1, tierId: '', lastCountAt: stocks[i].lastCountAt,
    });
    const entry = entries[i];
    assert.equal(entry.merchantId, merchantId);
    assert.equal(entry.productId, product.id);
    assert.equal(entry.type, 'adjust');
    assert.equal(entry.quantity, 1);
    assert.equal(entry.balanceAfter, 1);
    assert.match(String(entry.note), /count_correction.*已送達.*尚未定價.*hq-actor/);
    for (const key of ['settlementQuantity', 'unitPrice', 'commissionAmount', 'companyRevenue']) {
      assert.equal(entry[key], 0);
    }
  }
});

test('a late ledger failure aborts all writes in the same transaction', async () => {
  f = fixture();
  f.state.failLedger = true;
  await assert.rejects(confirmHaohaoCount(merchantId, form), /transaction interrupted/);
  assert.equal(f.state.products.length + f.state.stocks.length + f.state.entries.length, 0);
});
