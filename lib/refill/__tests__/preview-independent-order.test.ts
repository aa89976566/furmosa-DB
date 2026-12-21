import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { prisma } from '@/lib/prisma';
import { trialKey } from '@/lib/refill/preview-card';
import { initiateRefillPayment } from '@/lib/refill/payment';
import { createRefillOrder } from '@/lib/refill/service';

const priorId = 'cpreviewold00000000000001';
const request = {
  customerId: 'owner', requestedFlavourId: 'chicken', requestedOrderType: 'first' as const,
  idempotencyKey: 'phone-tab-a',
};
const independent = { ...request, previewPriorOrderId: priorId };
const blocked = { code: 'PREVIEW_ORDER_SCOPE', status: 409 };
const receipt = { purpose: 'refill', status: 'paid', provider: 'ecpay', amount: 129 };
const paid = {
  id: priorId, customerId: 'owner', merchantId: 'm1', requestedFlavourId: 'chicken',
  orderType: 'first', deliveryMode: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0,
  status: 'paid_waiting_return', paidAt: new Date(), payments: [receipt], idempotencyKey: 'old-key',
};
type Row = Omit<typeof paid, 'paidAt'> & { paidAt: Date | null };

function fixture(t: TestContext) {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  const host = 'refill-preview.vercel.app';
  const liff = '2011004252-lFGArUGj';
  Object.assign(process.env, {
    APP_ENV: 'preview', VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: host, VERCEL_GIT_COMMIT_REF: 'codex/rf1216',
    ECPAY_PREVIEW_LIFF_ID: liff, LINE_LIFF_ID_REFILL: liff, LINE_LOGIN_CHANNEL_ID: '2011004252',
    ECPAY_PREVIEW_STAGE_ENABLED: 'true', ECPAY_PREVIEW_UNTIL: String(Date.now() + 60_000),
    ECPAY_PREVIEW_TEST_MEMBERS: 'furmosa-9903', ECPAY_PREVIEW_PRIOR_ORDER_ID: priorId,
    ECPAY_MERCHANT_ID: '3002607', ECPAY_HASH_KEY: 'synthetic-key', ECPAY_HASH_IV: 'synthetic-iv',
    ECPAY_PAYMENT_URL: 'https://payment-stage.ecpay.com.tw/Cashier/AioCheckOut/V5',
    ECPAY_PREVIEW_STAGE_RELAY_URL: 'https://test-relay.trycloudflare.com/' + 'a'.repeat(48),
    ECPAY_RETURN_URL: 'https://' + host + '/api/payments/ecpay/return',
    ECPAY_ORDER_RESULT_URL: 'https://' + host + '/api/payments/ecpay/callback',
  });
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network request'));
  const merchant = { id: 'm1', merchantId: 'MER-1', name: '好好寵物美容', status: 'active' };
  const prior: Row = structuredClone(paid);
  const rows = [prior];
  const audits: string[] = [];
  let locked = false;
  const db = {
    customer: { findUnique: async () => ({ customerId: 'furmosa-9903', storeId: merchant.id }) },
    merchant: { findMany: async () => [merchant], findUnique: async () => merchant },
    store: { findUnique: async () => ({ name: merchant.name, slug: 'mer_1' }) },
    merchantCommercialModule: { findMany: async () => [] },
    refillFlavour: { findFirst: async () => ({ id: 'chicken', name: '菜菜雞' }) },
    $queryRaw: async (parts: TemplateStringsArray, value: string) => {
      if (parts.join('?').includes('merchant_refill_stocks')) {
        assert.ok(locked);
        assert.equal(value, 'mer_1');
        return [{ quantity: 2, name: '菜菜雞' }];
      }
      assert.match(parts.join('?'), /"Customer".*FOR (?:NO KEY )?UPDATE/is);
      assert.equal(value, request.customerId);
      locked = true;
      return [{ id: value }];
    },
    refillOrder: {
      findMany: async () => [prior],
      findUnique: async ({ where }: { where: { id?: string; idempotencyKey?: string } }) =>
        rows.find(row => where.id ? row.id === where.id : row.idempotencyKey === where.idempotencyKey) ?? null,
      findFirst: async ({ where }: { where: {
        customerId: string; merchantId: string; requestedFlavourId: string; orderType: string;
        id?: { not: string }; status: { in: string[] };
      } }) => {
        assert.ok(locked);
        assert.equal(where.customerId, 'owner');
        assert.equal(where.merchantId, 'm1');
        assert.equal(where.requestedFlavourId, 'chicken');
        assert.equal(where.orderType, 'first');
        assert.ok(where.status.in.includes('paid_waiting_return'));
        if (where.id) assert.deepEqual(where.id, { not: priorId });
        return rows.find(row => row.id !== where.id?.not && where.status.in.includes(row.status)) ?? null;
      },
      create: async ({ data }: { data: Omit<Row, 'id' | 'paidAt' | 'payments'> }) => {
        assert.ok(locked);
        const row = { ...data, id: 'new-' + rows.length, paidAt: null, payments: [] };
        rows.push(row);
        return row;
      },
    },
    refillAuditLog: {
      create: async ({ data }: { data: { action: string; refillOrderId: string } }) => {
        assert.equal(data.action, 'order_created');
        audits.push(data.refillOrderId);
      },
    },
  };
  // Deliberately omit all payment, cancellation, delivery and points writes from the transaction.
  function stub(target: object, key: string, handler: unknown) {
    const obj = target as Record<string, unknown>;
    const original = obj[key];
    obj[key] = handler;
    t.after(() => { obj[key] = original; });
  }
  for (const name of ['customer', 'merchant', 'store', 'merchantCommercialModule', 'refillFlavour'] as const) {
    for (const [method, handler] of Object.entries(db[name])) stub(prisma[name], method, handler);
  }
  const budgets: unknown[] = [];
  stub(prisma, '$transaction', async (fn: (tx: typeof db) => Promise<unknown>, options: unknown) => {
    budgets.push(options);
    try { return await fn(db); } finally { locked = false; }
  });
  return { rows, prior, audits, budgets, db };
}

test('checkout allows the locked checks and audit to finish in a bounded transaction', async t => {
  const { budgets, audits } = fixture(t);
  const result = await createRefillOrder(independent);
  assert.deepEqual(budgets, [{ timeout: 15_000, maxWait: 5_000 }]);
  assert.deepEqual(audits, [result.order.id]);
});

test('a closed transaction at audit never retries the insert or initiates payment', async t => {
  const { db, prior, budgets } = fixture(t);
  const insert = t.mock.method(db.refillOrder, 'create');
  t.mock.method(db.refillAuditLog, 'create', async () => {
    throw Object.assign(new Error('Transaction not found'), { code: 'P2028' });
  });
  await assert.rejects(createRefillOrder(independent), { code: 'P2028' });
  assert.equal(insert.mock.callCount(), 1);
  assert.equal(budgets.length, 1);
  assert.deepEqual(prior, paid);
});

test('ordinary entry preserves the original paid pickup without creating another order', async t => {
  const { rows, audits } = fixture(t);
  const result = await createRefillOrder(request);
  assert.equal(result.reused, true);
  assert.equal(result.order.id, priorId);
  assert.deepEqual(rows, [paid]);
  assert.deepEqual(audits, []);
});

test('only the independent draft can open the simulated checkout, and only once', async t => {
  const { rows, prior, db } = fixture(t);
  const created = await createRefillOrder(independent);
  const newId = created.order.id;
  const now = new Date();
  const paymentIds: string[] = [];
  const realTransaction = prisma.$transaction;
  const foreignDraft = { ...rows[1], id: 'existing-draft', idempotencyKey: 'earlier-test' };
  const tx = {
    $queryRaw: async () => [{ quantity: 2, name: '菜菜雞' }],
    merchant: db.merchant, store: db.store, merchantCommercialModule: db.merchantCommercialModule,
    refillOrder: {
      findMany: async () => [prior],
      findUnique: async ({ where }: { where: { id: string } }) => ({
        ...[...rows, foreignDraft].find(row => row.id === where.id), createdAt: now,
      }),
      findFirst: async ({ where }: { where: { id: string } }) => {
        assert.equal(where.id, newId);
        return { id: newId };
      },
      update: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        assert.equal(where.id, newId);
        rows[1].status = data.status;
      },
    },
    paymentOrder: { create: async ({ data }: { data: typeof receipt & { refillOrderId: string } }) => {
      assert.equal(data.refillOrderId, newId);
      paymentIds.push(data.refillOrderId);
      rows[1].payments.push(data);
      return { ...data, id: 'sandbox-payment' };
    } },
    refillAuditLog: { create: async () => ({}) },
  };
  const client = prisma as unknown as { $transaction: unknown };
  client.$transaction = async (fn: (value: typeof tx) => unknown, options: unknown) => {
    assert.deepEqual(options, { timeout: 15_000, maxWait: 5_000 });
    return fn(tx);
  };
  try {
    const checkout = (orderId: string) => initiateRefillPayment({ orderId, customerId: request.customerId });
    await assert.rejects(checkout(priorId), blocked);
    await assert.rejects(checkout(foreignDraft.id), blocked);
    const result = await checkout(newId);
    assert.equal(result.checkout.fields.CustomField1, newId);
    assert.equal(result.checkout.fields.ChoosePayment, 'Credit');
    assert.equal(result.checkout.fields.TotalAmount, '129');
    assert.equal(new URL(result.checkout.paymentUrl).host, 'payment-stage.ecpay.com.tw');
    await assert.rejects(checkout(newId), blocked);
    assert.deepEqual(paymentIds, [newId]);
    assert.deepEqual(prior, paid);
  } finally { client.$transaction = realTransaction; }
});

test('one unpaid queue rehearsal requires a completed mobile trial and cannot replace or repeat it', async t => {
  const { rows, prior, audits } = fixture(t);
  const originalKey = trialKey(request.customerId, priorId);
  process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = 'lookup:' + priorId;
  process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
  process.env.ECPAY_PREVIEW_RECONCILE_ENABLED = 'true';
  await assert.rejects(createRefillOrder(independent), blocked);
  const mobile = { ...structuredClone(paid), id: 'previous-mobile', idempotencyKey: originalKey };
  rows.push(mobile);
  await assert.rejects(createRefillOrder(independent), blocked);
  mobile.status = 'completed';
  const saved = structuredClone(mobile);
  const draft = await createRefillOrder(independent);
  assert.equal(draft.reused, false);
  assert.notEqual(draft.order.idempotencyKey, originalKey);
  assert.equal(draft.order.totalAmount, 129);
  rows[2].status = 'payment_pending';
  const same = await createRefillOrder({ ...independent, idempotencyKey: 'second-tab' });
  assert.equal(same.reused, true);
  assert.equal(same.order.id, draft.order.id);
  assert.deepEqual(prior, paid);
  assert.deepEqual(mobile, saved);
  assert.deepEqual(audits, [draft.order.id]);
  process.env.ECPAY_PREVIEW_RECONCILE_ENABLED = 'false';
  await assert.rejects(createRefillOrder(independent), blocked);
});

test('explicit Preview checkout creates one independent draft even across tabs or a terminal result', async t => {
  const { rows, prior, audits } = fixture(t);
  const result = await createRefillOrder(independent);
  assert.equal(result.reused, false);
  assert.notEqual(result.order.id, priorId);
  assert.equal(result.order.status, 'draft');
  assert.equal(result.order.totalAmount, 129);
  assert.equal(result.order.idempotencyKey, trialKey(request.customerId, priorId));
  for (const status of ['draft', 'payment_pending', 'paid_waiting_return', 'completed']) {
    rows[1].status = status;
    const duplicate = await createRefillOrder({ ...independent, idempotencyKey: 'other-tab-' + status });
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.order.id, result.order.id);
  }
  assert.equal(rows.length, 2);
  assert.deepEqual(prior, paid);
  assert.deepEqual(audits, [result.order.id]);
});

test('the exception for one paid pickup cannot hide another pending checkout', async t => {
  const { rows, audits } = fixture(t);
  const pending = {
    ...paid, id: 'pending', idempotencyKey: 'earlier-tab', status: 'payment_pending',
    paidAt: null, payments: [{ ...receipt, status: 'pending' }],
  };
  rows.push(pending);
  const before = structuredClone(rows);
  await assert.rejects(createRefillOrder(independent), blocked);
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, []);
});

test('a different prior order, missing configuration or unapproved member cannot request a new draft', async t => {
  const { rows, audits } = fixture(t);
  await assert.rejects(createRefillOrder({ ...independent, previewPriorOrderId: 'other' }), blocked);
  await assert.rejects(createRefillOrder({ ...request, idempotencyKey: trialKey('owner', priorId) }), blocked);
  delete process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID;
  await assert.rejects(createRefillOrder(independent), blocked);
  process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = priorId;
  process.env.ECPAY_PREVIEW_TEST_MEMBERS = 'other-member';
  await assert.rejects(createRefillOrder(independent), blocked);
  process.env.ECPAY_PREVIEW_TEST_MEMBERS = 'furmosa-9903';
  process.env.ECPAY_PREVIEW_UNTIL = String(Date.now() - 1);
  await assert.rejects(createRefillOrder(independent), blocked);
  assert.deepEqual(rows, [paid]);
  assert.deepEqual(audits, []);
});

test('the mobile trial stays confined to the dedicated Preview branch and test gateway', async t => {
  const { rows, audits } = fixture(t);
  for (const [key, value] of Object.entries({
    VERCEL_GIT_COMMIT_REF: 'codex/other', VERCEL_ENV: 'production', APP_ENV: 'production',
    ECPAY_PAYMENT_URL: 'https://other.invalid/checkout', ECPAY_PREVIEW_STAGE_ENABLED: 'false',
  })) {
    const saved = process.env[key];
    process.env[key] = value;
    await assert.rejects(createRefillOrder(independent), blocked, key);
    process.env[key] = saved;
  }
  assert.deepEqual(rows, [paid]);
  assert.deepEqual(audits, []);
});

test('only one settled ECPay receipt on the exact original first jar can qualify', async t => {
  const { prior, rows, audits } = fixture(t);
  const changes: Partial<Row>[] = [
    { customerId: 'other' }, { merchantId: 'other' }, { requestedFlavourId: 'beef' },
    { status: 'payment_pending' }, { paidAt: null }, { orderType: 'exchange' }, { deliveryMode: 'exchange' },
    { totalAmount: 99 }, { baseAmount: 99 }, { extraAmount: 30 }, { payments: [] },
    { payments: [{ ...receipt, amount: 99 }] }, { payments: [{ ...receipt, provider: 'other' }] },
    { payments: [{ ...receipt, purpose: 'extra_topup' }] }, { payments: [{ ...receipt, status: 'pending' }] },
    { payments: [receipt, { ...receipt, status: 'pending' }] },
  ];
  for (const change of changes) {
    Object.assign(prior, structuredClone(paid), change);
    await assert.rejects(createRefillOrder(independent), blocked, JSON.stringify(change));
    assert.equal(rows.length, 1);
  }
  assert.deepEqual(audits, []);
});
