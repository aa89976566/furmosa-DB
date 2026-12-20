import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { test } from 'node:test';

// Use only the local, in-memory rows. No Prisma client or database is loaded.
const load = createRequire(import.meta.url);
const prismaPath = load.resolve('@/lib/prisma');
const fake = new Module(prismaPath);
const merchant = { id: 'm1', merchantId: 'MER-1', name: '本店', status: 'active' };

function order(id: string, status: string, time: number, merchantId = 'm1') {
  return {
    id, merchantId, status, createdAt: new Date(time),
    paidAt: status === 'payment_pending' ? null : new Date(time),
    customer: { name: '測試會員' }, appointment: null, requestedFlavour: { name: '菜菜雞' },
    orderType: 'first', deliveryMode: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0,
    payments: [] as { status: string; amount: number; purpose: string; paidAt?: Date | null; callbackPayload?: unknown }[],
  };
}
type Order = ReturnType<typeof order>;
type Sort = Partial<Record<'id' | 'createdAt' | 'status', 'asc' | 'desc'>>;
type Query = {
  where: { merchantId?: string; status: { in: string[] } };
  orderBy: Sort[];
  take: number;
  include: { payments: { where?: { status: string } } };
};

const rows: Order[] = [];
fake.exports = { prisma: {
  merchant: { findUnique: async () => merchant },
  store: { findUnique: async () => ({ id: 's1', slug: 'mer_1', name: '本店' }) },
  merchantRefillStock: { findMany: async () => [] },
  refillPlanSettings: { findUnique: async () => null },
  jarCode: { findMany: async () => [], count: async () => 0 },
  refillOrder: {
    findMany: async ({ where, orderBy, take, include }: Query) => rows
      .filter((row) => (!where.merchantId || row.merchantId === where.merchantId)
        && where.status.in.includes(row.status))
      .sort((a, b) => {
        for (const spec of orderBy) {
          const field = Object.keys(spec)[0] as keyof Sort;
          const sign = spec[field] === 'asc' ? 1 : -1;
          if (a[field] < b[field]) return -sign;
          if (a[field] > b[field]) return sign;
        }
        return 0;
      })
      .slice(0, take)
      .map((row) => ({
        ...row,
        payments: row.payments.filter((p) => !include.payments.where || p.status === include.payments.where.status),
      })),
  },
} };
fake.loaded = true;
load.cache[prismaPath] = fake;
const { listMerchantRefillOrders } = load('@/lib/refill/merchant') as typeof import('@/lib/refill/merchant');
const { loadMerchantRefillDashboard } = load('@/lib/refill/merchant-dashboard') as typeof import('@/lib/refill/merchant-dashboard');

test('POS 集點紀錄只依本店同會員的已交付新罐，顯示實際口味和預購編號', async t => {
  const { prisma } = fake.exports;
  const codes = ['01234567', '01234568', '01234569', '01234570'];
  t.mock.method(prisma.jarCode, 'findMany', async () => codes.map((code, index) => ({
    id: 'jar-' + index, code, redeemedAt: new Date(), pointValue: 1, redeemedByCustomerId: 'member',
    issuedMerchantId: index === 3 ? 'other-shop' : 'm1', redeemedByCustomer: { name: '本店會員' },
  })));
  const requests: string[][] = [];
  type DeliveryQuery = { where: { merchantId: string; status: string; newContainerSerial?: { in: string[] } } };
  t.mock.method(prisma.refillOrder, 'findMany', async ({ where }: DeliveryQuery) => {
    if (!where.newContainerSerial) return [];
    assert.equal(where.merchantId, 'm1');
    assert.equal(where.status, 'completed');
    requests.push(where.newContainerSerial.in);
    const delivery = { id: 'delivered', customerId: 'member', newContainerSerial: codes[0],
      deliveredFlavour: { name: '菜菜雞' }, requestedFlavour: { name: '棒棒牛' } };
    return [delivery, { ...delivery, id: 'not-mine', customerId: 'other', newContainerSerial: codes[1] },
      { ...delivery, id: 'ambiguous-1', newContainerSerial: codes[2] },
      { ...delivery, id: 'ambiguous-2', newContainerSerial: codes[2] }];
  });
  const { transactions } = await loadMerchantRefillDashboard('m1');
  assert.deepEqual(requests, [codes.slice(0, 3)]);
  assert.equal(transactions[0].productName, '菜菜雞');
  assert.equal(transactions[0].refillOrderId, 'delivered');
  for (const other of transactions.slice(1)) {
    assert.equal(other.refillOrderId, undefined);
    assert.notEqual(other.productName, '菜菜雞');
  }
  for (const code of codes) assert.ok(!JSON.stringify(transactions).includes(code));
});

test('本店逾 50 筆已完成紀錄也不會擠掉剛付款或先前未領的訂單', async () => {
  rows.length = 0;
  rows.push(
    ...Array.from({ length: 60 }, (_, i) => order('done-' + i, 'completed', 10 + i)),
    order('new', 'paid_waiting_return', 100),
    order('older', 'paid_waiting_return', 1),
    order('verified', 'old_container_verified', 3),
    order('topup', 'awaiting_extra_payment', 2),
    order('pending', 'payment_pending', 101),
    order('other-store', 'paid_waiting_return', 102, 'm2'),
    order('other-done', 'completed', 103, 'm2'),
  );
  const orders = await listMerchantRefillOrders('m1');
  assert.ok(orders.some(({ id }) => id === 'new'));
  assert.ok(orders.some(({ id }) => id === 'older'));
  assert.ok(orders.some(({ id }) => id === 'done-59'));
  assert.ok(orders.some(({ id }) => id === 'pending'));
  assert.equal(orders.some(({ id }) => id.startsWith('other-')), false);
  assert.equal(orders.length, 50);
  assert.equal(new Set(orders.map((row) => row.id)).size, 50);

  const dashboard = await loadMerchantRefillDashboard('m1');
  assert.deepEqual(dashboard.pendingOrders.map(({ id }) => id), ['new', 'verified', 'topup', 'older']);
});

test('待交付只採本店有效的已付狀態，保留舊單的付款紀錄判斷', async () => {
  const legacy = { ...order('legacy', 'paid_waiting_return', 1), paidAt: null };
  legacy.payments.push({ status: 'paid', amount: 129, purpose: 'refill', paidAt: new Date(1) });
  const undated = { ...order('undated', 'paid_waiting_return', 3), paidAt: null };
  undated.payments.push({ status: 'paid', amount: 129, purpose: 'refill', paidAt: null });
  const extraOnly = { ...order('extraOnly', 'paid_waiting_return', 4), paidAt: null };
  extraOnly.payments.push({ status: 'paid', amount: 30, purpose: 'extra_topup', paidAt: new Date(4) });
  const unconfirmed = { ...order('unconfirmed', 'paid_waiting_return', 2), paidAt: null };
  unconfirmed.payments.push({ status: 'failed', amount: 129, purpose: 'refill' });
  rows.length = 0;
  rows.push(
    legacy, unconfirmed, undated, extraOnly,
    { ...order('pending', 'payment_pending', 3), paidAt: new Date(3) },
    ...['completed', 'draft', 'payment_failed', 'cancelled', 'expired'].map((status) => order(status, status, 5)),
  );
  assert.deepEqual((await loadMerchantRefillDashboard('m1')).pendingOrders.map(({ id }) => id), ['legacy']);
  assert.deepEqual(await listMerchantRefillOrders(''), []);
  assert.deepEqual(await listMerchantRefillOrders(undefined as unknown as string), []);
});

test('POS 顯示首罐、續罐、待補款及已補款的正確金額與空罐要求', async () => {
  const React = load('react');
  Object.assign(globalThis, { React });
  const { renderToStaticMarkup } = load('react-dom/server');
  const { AppRouterContext } = load('next/dist/shared/lib/app-router-context.shared-runtime');
  const { RefillWorkspace } = load('@/components/pos/refill-workspace');
  const { JSDOM } = load('jsdom');

  async function render(row: Order) {
    rows.length = 0;
    rows.push(row);
    const dashboard = await loadMerchantRefillDashboard('m1');
    const page = React.createElement(RefillWorkspace, {
      account: { storeName: '本店', username: 'test', staffName: '測試店員' }, dashboard,
    });
    const markup = renderToStaticMarkup(React.createElement(AppRouterContext.Provider, { value: {} }, page));
    const document = new JSDOM(markup).window.document;
    const delivery = document.querySelector('ol[aria-label="到店交付確認步驟"]').closest('section');
    return { text: delivery.textContent as string, checkbox: Boolean(delivery.querySelector('[type=checkbox]')) };
  }

  const first = order('o1', 'paid_waiting_return', 10);
  const exchange = { ...first, orderType: 'exchange', deliveryMode: 'exchange', baseAmount: 99, totalAmount: 99,
    payments: [{ status: 'paid', purpose: 'refill', amount: 99, paidAt: new Date(1) }],
  };
  const topup = await render({ ...exchange, deliveryMode: 'first', extraAmount: 30, totalAmount: 129 });
  assert.match(topup.text, /已補差額.*NT\$129/);
  assert.doesNotMatch(topup.text, /NT\$99|需確認收到實體空罐/);
  assert.equal(topup.checkbox, false);
  const waiting = await render({ ...exchange, status: 'awaiting_extra_payment' });
  assert.match(waiting.text, /NT\$99.*補付 NT\$30/);
  assert.doesNotMatch(waiting.text, /需確認收到實體空罐/);
  assert.equal(waiting.checkbox, false);
  for (const status of ['pending', 'failed']) {
    const pending = await render({ ...exchange, status: 'awaiting_extra_payment',
      payments: [...exchange.payments, { purpose: 'extra_topup', amount: 30, status, callbackPayload: { RtnCode: '10300066' } }],
    });
    assert.match(pending.text, /補款確認中/);
    assert.doesNotMatch(pending.text, /等待補差額|補付 NT|尚待補款|通知會員補款/);
    const [dto] = await listMerchantRefillOrders('m1');
    assert.doesNotMatch(JSON.stringify(dto), /10300066|callbackPayload|auditLogs|payments/);
  }
  const inconsistent = await render({ ...exchange, status: 'awaiting_extra_payment', payments: [] });
  assert.match(inconsistent.text, /付款待核對/);
  assert.doesNotMatch(inconsistent.text, /補付 NT|等待補差額/);
  const regular = await render(exchange);
  assert.match(regular.text, /續罐 NT\$99/);
  assert.equal(regular.checkbox, true);
  const initial = await render(first);
  assert.match(initial.text, /首罐 NT\$129/);
  assert.equal(initial.checkbox, false);
});
