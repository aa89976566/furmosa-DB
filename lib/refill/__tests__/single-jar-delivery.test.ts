import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { beforeEach, test } from 'node:test';

// Exercise the real POST handler and service with in-memory rows only.
const load = createRequire(import.meta.url);
function stub(path: string, exports: object) {
  const resolved = load.resolve(path);
  const instance = new Module(resolved);
  instance.exports = exports;
  instance.loaded = true;
  load.cache[resolved] = instance;
}

const session = { merchantId: 'shop', merchantUserId: 'staff' };
const payload = { flavourId: 'beef', quantity: 1, newSerial: '00000012', emptyJarConfirmed: true };
const db = {};
let signedIn = true;
const notifications: string[] = [];
stub('@/lib/prisma', { prisma: db });
stub('@/lib/merchant-auth', { getMerchantSessionFromCookies: async () => signedIn ? session : null });
stub('@/lib/automation/line-jobs', {
  enqueueRefillCompletedNotification: async (id: string, points: boolean) => {
    assert.equal(points, false);
    notifications.push(id);
    return { id };
  },
  safelyAttemptAutomationJob: async () => {},
});
const { POST } = load('@/app/api/merchant/refill-orders/[id]/complete/route') as
  typeof import('@/app/api/merchant/refill-orders/[id]/complete/route');
const { POST: missing } = load('@/app/api/merchant/refill-orders/[id]/mark-missing-container/route') as
  typeof import('@/app/api/merchant/refill-orders/[id]/mark-missing-container/route');
const { listMerchantRefillOrders } = load('@/lib/refill/merchant') as typeof import('@/lib/refill/merchant');
const { getRefillOrderForCustomer } = load('@/lib/refill/service') as typeof import('@/lib/refill/service');
beforeEach(() => {
  signedIn = true;
  notifications.length = 0;
});

type Row = Record<string, unknown>;
function fixture(requestedFlavourId: string | null = 'chicken', held = 0) {
  const order: Row = {
    id: 'one', customerId: 'member', merchantId: 'shop', customer: { name: '測試會員' },
    merchant: { id: 'shop', merchantId: 'SHOP', name: '測試店' }, baseAmount: 99, extraAmount: 0,
    requestedFlavourId, requestedFlavour: { name: '菜菜雞' }, orderType: 'exchange', deliveryMode: 'exchange',
    status: 'paid_waiting_return', createdAt: new Date(), paidAt: new Date(), payments: [], totalAmount: 99,
  };
  const stock = { id: 'stock', flavourId: 'beef', flavour: { name: '棒棒牛', weightGrams: 0, isActive: true },
    quantity: 1, isAvailable: true };
  const readOrder = (include?: Row) => ({
    ...order, deliveredFlavour: include?.deliveredFlavour && order.deliveredFlavourId === stock.flavourId ? stock.flavour : null,
  });
  const jar = { id: 'serial', code: payload.newSerial, status: 'unused', redeemedByCustomerId: null, pointValue: 1 };
  const writes: string[] = [];
  const audits: Row[] = [];
  const reads: string[] = [];
  const update = (model: string, row: Row) => async ({ data }: { data: Row }) => {
    writes.push(model);
    Object.assign(row, data);
    return { count: 1 };
  };
  Object.assign(db, {
    merchant: { findUnique: async () => {
      reads.push('merchant');
      return { id: 'shop', merchantId: 'SHOP', name: '測試店', status: 'active' };
    } },
    store: { findUnique: async () => ({ id: 'store', slug: 'shop', name: '測試店' }) },
    $transaction: async (run: (tx: object) => unknown) => run(db),
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join('?');
      if (sql.includes('AS "pointsBalance"')) {
        const keys = (values[0] as { values: unknown[] }).values;
        assert.ok(keys.includes(order.customerId) && keys.includes(order.merchantId));
        return [{ pointsBalance: 0 }];
      }
      if (sql.includes('refill_flavours')) return []; // No linked product.
      assert.match(sql, /FOR UPDATE/);
      if (sql.includes('refill_orders')) assert.deepEqual(values, ['one', 'shop']);
      if (sql.includes('merchant_refill_stocks')) {
        assert.deepEqual(values, ['store', 'beef']);
        reads.push('stock lock');
      }
      return [{ id: 'row' }];
    },
    refillOrder: {
      findFirst: async () => null,
      findUnique: async ({ include }: { include?: Row }) => readOrder(include),
      findMany: async ({ where, include }: { where: Row & { status: { in: string[] } }; include?: Row }) => {
        if (!where.requestedFlavourId) {
          return where.status.in.includes(String(order.status)) ? [readOrder(include)] : [];
        }
        assert.equal(reads.at(-1), 'stock lock');
        assert.equal(where.merchantId, 'shop');
        assert.deepEqual(where.requestedFlavourId, { in: ['beef'] });
        assert.deepEqual(where.id, { not: 'one' });
        reads.push('held');
        return Array.from({ length: held }, (_, i) => ({ ...order, id: 'other-' + i, requestedFlavourId: 'beef' }));
      },
      updateMany: update('order', order),
    },
    jarCode: { findUnique: async () => ({ ...jar }), updateMany: update('jar', jar) },
    merchantRefillStock: {
      findUnique: async () => ({ ...stock }),
      updateMany: async ({ data }: { data: { quantity: { decrement: number } } }) => {
        stock.quantity -= data.quantity.decrement;
        writes.push('stock');
        return { count: 1 };
      },
    },
    refillStockTxn: { create: async ({ data }: { data: Row }) => {
      assert.deepEqual([data.changeQty, data.quantityAfter, data.flavourId], [-1, 0, 'beef']);
      writes.push('stock txn');
    } },
    memberPointsLedger: { findFirst: async () => null },
    statusAuditLog: { findFirst: async () => null },
    refillAuditLog: { findFirst: async () => null, create: async ({ data }: { data: Row }) => audits.push(data) },
  });
  return { order, stock, jar, reads, writes, audits };
}

async function submit(changes: Row = {}) {
  const response = await POST(new Request('https://pos.example.test/complete', {
    method: 'POST', body: JSON.stringify({ ...payload, ...changes }),
  }), { params: Promise.resolve({ id: 'one' }) });
  return { status: response.status, ...await response.json() };
}

test('試行僅開放首罐，POS 舊分頁不能改為無法付款的待補單，仍可保留下次領取', async t => {
  const saved = process.env;
  process.env = { ...saved, VERCEL_ENV: 'preview', ECPAY_PREVIEW_LIFF_ID: 'ci-offline' };
  t.after(() => { process.env = saved; });
  const { order, writes, audits } = fixture('beef');
  const post = (choice: string) => missing(new Request('https://pos.example.test/missing', {
    method: 'POST', body: JSON.stringify({ choice }),
  }), { params: Promise.resolve({ id: 'one' }) });
  signedIn = false;
  assert.equal((await post('topup')).status, 401);
  signedIn = true;
  const denied = await post('topup');
  assert.equal(denied.status, 409);
  assert.match((await denied.json()).error, /未開放補款/);
  assert.deepEqual([order.status, writes, audits, notifications], ['paid_waiting_return', [], [], []]);
  assert.equal((await post('keep')).status, 200);
  assert.equal(order.status, 'paid_waiting_return');
  assert.deepEqual(writes, ['order']);
  assert.deepEqual(audits.map(a => a.action), ['missing_container_keep']);
});

test('交付只接受數值 1 和一組 8 位序號，錯誤輸入不讀寫訂單、庫存或序號', async () => {
  const { reads, writes, audits } = fixture('beef');
  signedIn = false;
  assert.equal((await submit()).status, 401);
  signedIn = true;
  for (const body of ['null', '{']) {
    const response = await POST(new Request('https://pos.example.test/complete', { method: 'POST', body }),
      { params: Promise.resolve({ id: 'one' }) });
    assert.equal(response.status, 400);
  }
  for (const quantity of [2, 1.99, 0.1, 0, -1, 20, '1', true, null, undefined, [1], {}]) {
    const result = await submit({ quantity });
    assert.equal(result.status, 400);
    assert.equal(result.code, 'INVALID_DELIVERY');
  }
  for (const newSerial of ['12345678-87654321', 'X12345678', '0000001', 12345678, ['12345678']]) {
    assert.equal((await submit({ newSerial })).code, 'INVALID_SERIAL');
  }
  assert.deepEqual([reads, writes, audits, notifications], [[], [], [], []]);
});

test('未取得換款同意或只剩其他訂單保留的口味，不發序號、不扣庫存', async () => {
  for (const requested of ['chicken', null]) {
    const { writes, audits, reads } = fixture(requested, 1);
    if (requested) for (const substitutionConfirmed of [undefined, false, 1, 'true']) {
      assert.equal((await submit({ substitutionConfirmed })).code, 'NEED_SUBSTITUTION_CONSENT');
    }
    assert.equal((await submit({ substitutionConfirmed: true })).code, 'INSUFFICIENT_STOCK');
    assert.equal(reads.at(-1), 'held');
    assert.deepEqual([writes, audits, notifications], [[], [], []]);
  }
});

test('僅同一筆換款交付可重送，稽核保留原口味、同意與實際交付，會員與 POS 顯示實際品項', async () => {
  const { order, stock, jar, writes, audits } = fixture();
  const approved = { substitutionConfirmed: true };
  assert.equal((await submit(approved)).repeated, false);
  assert.equal((await submit(approved)).repeated, true);
  for (const conflict of [{ newSerial: '00009999' }, { flavourId: 'chicken' },
    { substitutionConfirmed: false }, { emptyJarConfirmed: false }]) {
    assert.equal((await submit({ ...approved, ...conflict })).code, 'ALREADY_COMPLETED');
  }
  assert.equal((await submit({ ...approved, quantity: 2 })).code, 'INVALID_DELIVERY');
  assert.deepEqual([order.status, order.deliveredQuantity, order.deliveredFlavourId, order.newContainerSerial],
    ['completed', 1, 'beef', payload.newSerial]);
  assert.deepEqual([jar.status, jar.redeemedByCustomerId, stock.quantity], ['issued', 'member', 0]);
  assert.deepEqual(writes, ['jar', 'stock', 'stock txn', 'order']);
  assert.deepEqual(notifications, ['one']);
  assert.equal(audits.length, 1);
  const detail = audits[0].detail as Row;
  assert.deepEqual([audits[0].actorId, detail.requestedFlavourId, detail.substitutionConfirmed, detail.flavourId, detail.quantity],
    ['staff', 'chicken', true, 'beef', 1]);
  const [delivered] = await listMerchantRefillOrders('shop');
  assert.deepEqual([delivered.requestedFlavourId, delivered.productLabel, delivered.deliveredQuantity], ['chicken', '棒棒牛', 1]);
  const receipt = await getRefillOrderForCustomer('one', 'member');
  assert.deepEqual([receipt.requestedFlavour?.name, receipt.deliveredFlavour?.name, receipt.deliveredQuantity], ['菜菜雞', '棒棒牛', 1]);
});

test('原口味可交付已保留的最後一罐，不產生換款同意', async () => {
  const { reads, audits } = fixture('beef', 1);
  assert.equal((await submit()).repeated, false);
  assert.equal(reads.includes('held'), false);
  assert.equal((audits[0].detail as Row).substitutionConfirmed, false);
});

test('不可在扣庫後才發現新罐被排除、屬於別店、點數不符或有回收紀錄', async () => {
  for (const change of [{ code: '79984418' }, { issuedMerchantId: 'other' }, { pointValue: 2 },
    { returnedAt: new Date() }, { lockedByRefillOrderId: 'prior' }]) {
    const { jar, stock, writes, order } = fixture('beef');
    Object.assign(jar, change);
    const result = await submit({ newSerial: jar.code });
    assert.equal(result.code, 'SERIAL_USED');
    assert.equal(stock.quantity, 1);
    assert.deepEqual(writes, []);
    assert.equal(order.status, 'paid_waiting_return');
    assert.equal(notifications.length, 0);
  }
});
