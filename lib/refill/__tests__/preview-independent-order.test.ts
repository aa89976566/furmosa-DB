import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import targets from '@/config/deployment-targets.json';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { phoneTrial, retiredDraft, priorCardTrialId, trialKey, trialPrefix } from '@/lib/refill/preview-card';
import { initiateRefillPayment } from '@/lib/refill/payment';
import { createRefillOrder, getRefillOrderForCustomer } from '@/lib/refill/service';

const priorId = 'cpreviewold00000000008ycn';
const lookupId = 'cpreviewold0000000000n2v0';
const phonePriorId = 'cpreviewold0000000000y69k';
const heldIds = [phonePriorId, lookupId, priorId, retiredDraft];
const request = {
  customerId: 'owner', requestedFlavourId: 'chicken', requestedOrderType: 'first' as const,
  idempotencyKey: 'phone-tab-a',
};
const independent = { ...request, previewPriorOrderId: priorId };
const phoneRequest = { ...request, previewPriorOrderId: phonePriorId, previewAdminId: 'test-admin' };
const blocked = { code: 'PREVIEW_ORDER_SCOPE', status: 409 };
const receipt = { purpose: 'refill', status: 'paid', provider: 'ecpay', amount: 129 };
const paid = {
  id: priorId, customerId: 'owner', merchantId: 'merchant_haohao', requestedFlavourId: 'chicken',
  orderType: 'first', deliveryMode: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0,
  status: 'paid_waiting_return', paidAt: new Date(), payments: [receipt], idempotencyKey: 'old-key',
};
type Payment = typeof receipt & { paidAt?: Date | null; merchantTradeNo?: string };
type Row = Omit<typeof paid, 'paidAt' | 'payments'> & { paidAt: Date | null; payments: Payment[] };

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
  const merchant = { id: paid.merchantId, merchantId: 'MER-0029', name: '好好寵物美容', status: 'active' };
  const prior: Row = structuredClone(paid);
  const rows = [prior];
  const stock = { quantity: 2, enabled: true, bound: true };
  const phoneRow = (sql: Prisma.Sql, write: boolean) => {
    assert.match(sql.sql, /merchant_refill_stocks/);
    assert.match(sql.sql, /f.is_active/);
    assert.match(sql.sql, /c."customerId" = 'furmosa-9903'/);
    assert.equal(sql.sql.includes('FOR UPDATE OF s'), write);
    assert.deepEqual(sql.values, ['owner', 'mer_0029', 'chicken', merchant.id, merchant.merchantId]);
    return stock.bound ? [stock] : [];
  };
  const audits: string[] = [];
  let locked = false;
  const db = {
    user: { findUnique: async ({ where }: { where: { id: string } }) =>
      ({ role: where.id === 'test-admin' ? 'admin' : 'staff' }) },
    customer: { findUnique: async () => ({ customerId: 'furmosa-9903', storeId: merchant.id }) },
    merchant: { findMany: async () => [merchant], findUnique: async () => merchant },
    store: { findUnique: async () => ({ name: merchant.name, slug: 'mer_0029' }) },
    merchantCommercialModule: { findMany: async () => [] },
    refillFlavour: { findFirst: async () => ({ id: 'chicken', name: '菜菜雞' }) },
    $queryRaw: async (parts: TemplateStringsArray | Prisma.Sql, value: string, ...rest: string[]) => {
      if ('sql' in parts) return phoneRow(parts, true);
      if (parts.join('?').includes('FROM refill_orders')) {
        assert.ok(locked);
        assert.match(parts.join('?'), /ORDER BY id FOR SHARE/);
        assert.deepEqual([value, ...rest], ['owner', ...heldIds]);
        return rows.filter(row => rest.includes(row.id)).map(row => ({ id: row.id }));
      }
      if (parts.join('?').includes('merchant_refill_stocks')) {
        assert.ok(locked);
        assert.equal(value, 'mer_0029');
        return [{ quantity: stock.quantity, name: '菜菜雞' }];
      }
      assert.match(parts.join('?'), /"Customer".*FOR (?:NO KEY )?UPDATE/is);
      assert.equal(value, request.customerId);
      locked = true;
      return [{ id: value }];
    },
    refillOrder: {
      findMany: async ({ where }: { where: { status: { in: string[] }; id?: unknown } }) => {
        if (!where.status.in.includes('payment_pending')) return [];
        assert.equal(where.id, undefined, 'all three previous reservations must count against physical stock');
        return rows.filter(row => row.requestedFlavourId === 'chicken' && where.status.in.includes(row.status));
      },
      findUnique: async ({ where }: { where: { id?: string; idempotencyKey?: string } }) =>
        rows.find(row => where.id ? row.id === where.id : row.idempotencyKey === where.idempotencyKey) ?? null,
      findFirst: async ({ where }: { where: {
        customerId: string; merchantId: string; requestedFlavourId: string; orderType: string;
        id?: { not?: string; notIn?: string[] }; status: { in: string[] };
      } }) => {
        assert.ok(locked);
        assert.equal(where.customerId, 'owner');
        assert.equal(where.merchantId, merchant.id);
        assert.equal(where.requestedFlavourId, 'chicken');
        assert.equal(where.orderType, 'first');
        assert.ok(where.status.in.includes('paid_waiting_return'));
        if (where.id?.notIn) assert.deepEqual(where.id.notIn, heldIds);
        else if (where.id) assert.deepEqual(where.id, { not: priorId });
        return rows.find(row => row.id !== where.id?.not && !where.id?.notIn?.includes(row.id) &&
          row.requestedFlavourId === where.requestedFlavourId && where.status.in.includes(row.status)) ?? null;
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
  return { rows, prior, audits, budgets, db, stock, phoneRow, stub };
}

function phoneFixture(t: TestContext) {
  const state = fixture(t);
  process.env.EXTERNAL_EFFECTS_MODE = 'disabled';
  process.env.DATABASE_URL = `postgresql://db.${targets.preview.database.projectRef}.supabase.co/${targets.preview.database.databaseName}`;
  process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = 'phone:' + priorId + ':' + lookupId + ':' + phonePriorId;
  const lookup: Row = {
    ...paid, id: lookupId, idempotencyKey: trialPrefix + 'lookup:owner:' + priorId,
    status: 'payment_pending', paidAt: null,
    payments: [{ ...receipt, status: 'pending', paidAt: null, merchantTradeNo: 'RFTEST0001' }],
  };
  const phonePrior: Row = {
    ...structuredClone(paid), id: phonePriorId, idempotencyKey: trialPrefix + 'phone:owner:' + priorId,
    payments: [{ ...receipt, paidAt: new Date(), merchantTradeNo: 'RFTEST0002' }],
  };
  const retired = { ...structuredClone(paid), id: retiredDraft,
    idempotencyKey: trialPrefix + 'phone:owner:' + phonePriorId, status: 'draft',
    paidAt: null, payments: [], createdAt: new Date(Date.now() - 3_900_000) };
  state.rows.push(lookup, phonePrior, retired);
  state.stock.quantity = 0;
  return { ...state, lookup, phonePrior, retired };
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

test('only the independent draft can open the simulated checkout, and only once', t => checkSinglePayment(t, false));
test('phone checkout leaves all four prior orders intact, and only issues a form once', t => checkSinglePayment(t, true));

async function checkSinglePayment(t: TestContext, phone: boolean) {
  const { rows, prior, db, stock, phoneRow } = phone ? phoneFixture(t) : fixture(t);
  const held = [...rows];
  const before = structuredClone(held);
  const created = await createRefillOrder(phone ? phoneRequest : independent);
  const newId = created.order.id;
  const draft = rows.find(row => row.id === newId)!;
  const now = new Date();
  const paymentIds: string[] = [];
  const realTransaction = prisma.$transaction;
  const foreignDraft = { ...draft, id: 'existing-draft', idempotencyKey: 'earlier-test' };
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray | Prisma.Sql) => {
      if ('sql' in sql) {
        if (sql.sql.includes('merchant_refill_stocks')) return phoneRow(sql, true);
        assert.match(sql.sql, /FOR UPDATE/);
        return [];
      }
      if (sql.join('?').includes('FOR SHARE')) return held;
      return [{ quantity: stock.quantity, name: '菜菜雞' }];
    },
    merchant: db.merchant, store: db.store, merchantCommercialModule: db.merchantCommercialModule,
    refillOrder: {
      findMany: async () => phone ? [...held, { ...draft, createdAt: now }] : held,
      findUnique: async ({ where }: { where: { id: string } }) => ({
        ...[...rows, foreignDraft].find(row => row.id === where.id), createdAt: now,
      }),
      findFirst: async ({ where }: { where: { id: string } }) => {
        assert.equal(where.id, newId);
        return { id: newId };
      },
      update: async ({ where, data }: { where: { id: string }; data: { status: string } }) => {
        assert.equal(where.id, newId);
        draft.status = data.status;
      },
    },
    paymentOrder: { create: async ({ data }: { data: typeof receipt & { refillOrderId: string } }) => {
      assert.equal(data.refillOrderId, newId);
      paymentIds.push(data.refillOrderId);
      draft.payments.push(data);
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
    for (const id of phone ? heldIds : [priorId]) await assert.rejects(checkout(id), blocked);
    await assert.rejects(checkout(foreignDraft.id), blocked);
    if (phone) {
      prior.status = 'completed';
      await assert.rejects(checkout(newId), blocked);
      prior.status = 'paid_waiting_return';
      stock.quantity = 3;
      await assert.rejects(checkout(newId), blocked);
      stock.quantity = 0;
      stock.bound = false;
      await assert.rejects(checkout(newId), blocked);
      stock.bound = true;
      assert.deepEqual(paymentIds, []);
    }
    const result = await checkout(newId);
    assert.equal(result.checkout.fields.CustomField1, newId);
    assert.equal(result.checkout.fields.ChoosePayment, 'Credit');
    assert.equal(result.checkout.fields.TotalAmount, '129');
    assert.equal(new URL(result.checkout.paymentUrl).host, 'payment-stage.ecpay.com.tw');
    await assert.rejects(checkout(newId), blocked);
    assert.deepEqual(paymentIds, [newId]);
    assert.deepEqual(prior, paid);
    assert.deepEqual(held, before);
    process.env.ECPAY_PREVIEW_UNTIL = String(Date.now() - 1);
    await assert.rejects(checkout(newId), { code: 'EXTERNAL_EFFECTS_DISABLED' });
  } finally { client.$transaction = realTransaction; }
}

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

test('phone checkout is one new first jar, never a previous order, across clicks and terminal outcomes', async t => {
  const { rows, audits } = phoneFixture(t);
  assert.deepEqual(phoneTrial(), { prior: phonePriorId, lookup: lookupId, base: priorId });
  assert.equal(priorCardTrialId(), phonePriorId);
  rows.push({ ...paid, id: 'unrelated', requestedFlavourId: 'beef', idempotencyKey: 'other-flavour' });
  const before = structuredClone(rows);
  await assert.rejects(createRefillOrder(request), blocked);
  await assert.rejects(createRefillOrder({ ...phoneRequest, previewPriorOrderId: lookupId }), blocked);
  await assert.rejects(createRefillOrder({ ...phoneRequest, idempotencyKey: rows[1].idempotencyKey }), blocked);
  const first = await createRefillOrder({ ...phoneRequest, clientAmount: 99 });
  assert.equal(first.reused, false);
  assert.equal(first.order.totalAmount, 129);
  assert.equal(first.order.status, 'draft');
  assert.equal(first.order.idempotencyKey, trialPrefix + 'phone:1228:owner:' + phonePriorId);
  for (const status of ['draft', 'payment_pending', 'paid_waiting_return', 'completed', 'cancelled']) {
    rows[before.length].status = status;
    const next = await createRefillOrder({ ...phoneRequest, idempotencyKey: 'second-tab-' + status });
    assert.equal(next.reused, true);
    assert.equal(next.order.id, first.order.id);
  }
  assert.equal(rows.length, before.length + 1);
  assert.deepEqual(rows.slice(0, before.length), before);
  assert.deepEqual(audits, [first.order.id]);
});

test('phone admission rejects any additional active chicken order and counts all three previous holds', async t => {
  const { rows, audits, stock } = phoneFixture(t);
  const before = structuredClone(rows);
  rows.push({ ...rows[1], id: 'extra', idempotencyKey: 'unrelated' });
  await assert.rejects(createRefillOrder(phoneRequest), blocked);
  rows.pop();
  stock.quantity = 3;
  await assert.rejects(createRefillOrder(phoneRequest), blocked);
  stock.quantity = 0;
  stock.enabled = false;
  await assert.rejects(createRefillOrder(phoneRequest), blocked);
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, []);
});

test('the customer cannot create a test draft, even with the correct prior order number', async t => {
  const { rows, audits, stock } = phoneFixture(t);
  const before = structuredClone(rows);
  await assert.rejects(createRefillOrder({ ...request, previewPriorOrderId: phonePriorId }), blocked);
  await assert.rejects(createRefillOrder(independent), blocked);
  await assert.rejects(createRefillOrder({ ...phoneRequest, previewPriorOrderId: priorId }), blocked);
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, []);
  assert.equal(stock.quantity, 0);
});

test('only an authenticated Preview admin may pre-stage the phone draft and audit its origin', async t => {
  const { db, rows, stock } = phoneFixture(t);
  const createAudit = t.mock.method(db.refillAuditLog, 'create');
  const before = structuredClone(rows);
  await assert.rejects(createRefillOrder({ ...phoneRequest, previewAdminId: 'staff' }), blocked);
  await assert.rejects(createRefillOrder({ ...phoneRequest, previewAdminId: ' ' }), blocked);
  await assert.rejects(createRefillOrder({ ...request, previewAdminId: 'test-admin' }), blocked);
  const configured = process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID;
  process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = priorId;
  await assert.rejects(createRefillOrder(phoneRequest), blocked);
  process.env.ECPAY_PREVIEW_PRIOR_ORDER_ID = configured;
  const { order } = await createRefillOrder(phoneRequest);
  assert.equal((await createRefillOrder(phoneRequest)).order.id, order.id);
  assert.equal(createAudit.mock.callCount(), 1);
  assert.partialDeepStrictEqual(createAudit.mock.calls[0].arguments[0].data, {
    actorType: 'system', actorId: 'test-admin', action: 'order_created', detail: { previewMobileDraft: true },
  });
  assert.deepEqual(rows.slice(0, before.length), before);
  assert.equal(rows[before.length].status, 'draft');
  assert.deepEqual(rows[before.length].payments, []);
  assert.equal(stock.quantity, 0);
});

test('QR reads only the new draft, requires its owner and never turns a prior reservation into a checkout', async t => {
  const { rows, db, stub, audits } = phoneFixture(t);
  const { order } = await createRefillOrder(phoneRequest);
  const before = structuredClone(rows);
  stub(prisma.refillOrder, 'findMany', db.refillOrder.findMany);
  stub(prisma.refillOrder, 'findUnique', async ({ where }: { where: { id: string } }) => ({
    ...rows.find(row => row.id === where.id),
    merchant: { id: 'merchant_haohao', merchantId: 'MER-0029', name: '好好寵物美容' },
    requestedFlavour: { id: 'chicken', name: '菜菜雞' },
  }));
  await assert.rejects(getRefillOrderForCustomer(order.id, 'other'), { code: 'ORDER_NOT_FOUND' });
  for (const id of heldIds) {
    const old = await getRefillOrderForCustomer(id, 'owner');
    assert.equal(old.canPay, false);
    assert.equal(old.canCancel, false);
    assert.equal('previewPhoneDraft' in old, false);
  }
  const current = await getRefillOrderForCustomer(order.id, 'owner');
  assert.ok('previewPhoneDraft' in current && current.previewPhoneDraft);
  assert.equal(current.canPay, true);
  assert.equal(current.canCancel, false);
  assert.equal(current.totalAmount, 129);
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, [order.id]);
});

test('phone scope fails closed outside its exact Preview, member, orders and test window', async t => {
  const { rows, audits, db } = phoneFixture(t);
  const before = structuredClone(rows);
  for (const [key, value] of Object.entries({
    APP_ENV: 'production', VERCEL_ENV: 'production', VERCEL_GIT_COMMIT_REF: 'other',
    DATABASE_URL: 'postgresql://other.invalid/postgres',
    EXTERNAL_EFFECTS_MODE: 'enabled', ECPAY_PREVIEW_STAGE_ENABLED: 'false',
    ECPAY_PREVIEW_UNTIL: String(Date.now() - 1), ECPAY_PREVIEW_LIFF_ID: 'other',
    LINE_LIFF_ID_REFILL: 'other', LINE_LOGIN_CHANNEL_ID: 'other',
    ECPAY_PAYMENT_URL: 'https://other.invalid', ECPAY_PREVIEW_TEST_MEMBERS: 'furmosa-9903,other',
    ECPAY_PREVIEW_PRIOR_ORDER_ID: 'phone:' + lookupId + ':' + priorId + ':' + phonePriorId,
  })) {
    const saved = process.env[key]!;
    process.env[key] = value;
    assert.equal(phoneTrial(), null, key);
    await assert.rejects(createRefillOrder(phoneRequest), blocked, key);
    process.env[key] = saved;
  }
  t.mock.method(db.refillOrder, 'findFirst', async () => {
    process.env.ECPAY_PREVIEW_UNTIL = String(Date.now() - 1);
    return null;
  });
  await assert.rejects(createRefillOrder(phoneRequest), blocked, 'expired during the locked checks');
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, []);
});

test('only the exact single pending lookup receipt can accompany the two paid first jars', async t => {
  const { rows, lookup, prior, audits } = phoneFixture(t);
  const original = structuredClone(lookup);
  const pending = original.payments[0];
  const changes: Partial<Row>[] = [
    { id: 'wrong-order' }, { idempotencyKey: trialPrefix + 'lookup:other:' + priorId },
    { customerId: 'other' }, { merchantId: 'another' }, { requestedFlavourId: 'beef' },
    { status: 'paid_waiting_return' }, { paidAt: new Date() }, { orderType: 'exchange' },
    { deliveryMode: 'exchange' }, { baseAmount: 99 }, { totalAmount: 99 }, { extraAmount: 30 },
    { payments: [] }, { payments: [pending, pending] }, { payments: [{ ...pending, status: 'paid' }] },
    { payments: [{ ...pending, paidAt: new Date() }] }, { payments: [{ ...pending, amount: 99 }] },
    { payments: [{ ...pending, provider: 'other' }] }, { payments: [{ ...pending, purpose: 'extra_topup' }] },
    { payments: [{ ...pending, merchantTradeNo: 'XTTEST0001' }] },
  ];
  for (const change of changes) {
    Object.assign(lookup, structuredClone(original), change);
    await assert.rejects(createRefillOrder(phoneRequest), blocked, JSON.stringify(change));
    assert.equal(rows.length, heldIds.length);
  }
  Object.assign(lookup, original);
  prior.status = 'completed';
  await assert.rejects(createRefillOrder(phoneRequest), blocked);
  assert.deepEqual(audits, []);
});

test('the previous phone payment must be settled, for the same member, and linked to the base order', async t => {
  const { rows, phonePrior, audits } = phoneFixture(t);
  const before = structuredClone(rows);
  const original = structuredClone(phonePrior);
  for (const change of [
    { idempotencyKey: trialPrefix + 'phone:other:' + priorId },
    { customerId: 'other' }, { status: 'completed' }, { paidAt: null },
    { payments: [] }, { payments: [{ ...receipt, status: 'pending' }] },
    { payments: [receipt, receipt] }, { totalAmount: 99 },
  ]) {
    Object.assign(phonePrior, structuredClone(original), change);
    await assert.rejects(createRefillOrder(phoneRequest), blocked);
  }
  Object.assign(phonePrior, original);
  assert.deepEqual(rows, before);
  assert.deepEqual(audits, []);
});

test('the retired draft must be expired, unchanged and without a trade', async t => {
  const { retired, audits } = phoneFixture(t);
  const old = structuredClone(retired);
  for (const change of [{ id: 'foreign' }, { status: 'payment_pending' }, { customerId: 'other' },
    { merchantId: 'other' }, { createdAt: new Date() }, { paidAt: new Date() },
    { payments: [receipt] }, { totalAmount: 99 }, { idempotencyKey: 'incorrect' }]) {
    Object.assign(retired, structuredClone(old), change);
    await assert.rejects(createRefillOrder(phoneRequest), blocked);
  }
  assert.deepEqual(audits, []);
});
