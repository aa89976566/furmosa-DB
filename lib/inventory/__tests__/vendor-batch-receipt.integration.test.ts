import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { postPurchaseReceipt } from '../post-purchase-receipt';
import { createPurchaseOrder, receivePurchaseOrder } from '../purchase-orders';
import { loadBatchReceipt } from '../vendor-batch-receipt';
import { saveVendorBatch } from '../vendor-batch-store';

// Only the disposable PostgreSQL service in CI. Never fall back to the app database
// or allow a URL parameter to override the loopback host.
function isolatedUrl() {
  const candidate = process.env.INVENTORY_TEST_DATABASE_URL;
  if (process.env.CI !== 'true' || !candidate) return;
  try {
    const url = new URL(candidate);
    if (['postgresql:', 'postgres:'].includes(url.protocol) &&
        ['127.0.0.1', 'localhost'].includes(url.hostname) &&
        ['/ci', '/inventory_test'].includes(url.pathname) && !url.search && !url.hash) return candidate;
  } catch { /* Skip malformed test configuration. */ }
}

function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [field, values] of Object.entries(fields)) {
    for (const value of [values].flat()) data.append(field, value);
  }
  return data;
}

const isolated = isolatedUrl();
test('PostgreSQL 叫貨換算、分批實收、併發確認與尾差入帳', { skip: !isolated }, async () => {
  const db = new PrismaClient({ datasources: { db: { url: isolated! } } });
  try {
    const stamp = randomUUID();
    const user = await db.user.create({ data: {
      email: `${stamp}@inventory.test`, name: 'CI', passwordHash: 'not-a-login', role: 'warehouse',
    } });
    const wh = await db.warehouse.create({ data: { code: stamp, name: 'CI isolated' } });
    const vendor = await db.vendor.create({ data: { vendorId: stamp, name: 'CI vendor', status: 'active' } });
    const product = (sku: string, unit: string, rule: string) => db.product.create({ data: {
      sku, productId: sku, name: 'CI ' + unit, price: 1, unit, vendorId: vendor.id,
      productCategory: 'STANDARD', status: 'active', notes: '[HQ供貨] stock\n[HQ進貨] ' + rule,
    } });
    const bag = await product(stamp + '-A', 'g', '袋 2 1 500');
    const box = await product(stamp + '-B', '瓶', '箱 1 1 - 瓶 12');
    const batchFields = { vendorId: vendor.id, productId: [bag.id, box.id] };
    let batch = await saveVendorBatch(db, user.id, form({
      ...batchFields, number: stamp, direct: '0', unit: ['袋', '箱'], quantity: ['2', '2'],
      version: [bag.updatedAt.toISOString(), box.updatedAt.toISOString()],
    }), 'order');
    async function deliver(document: string, received: string[], shipped = ['0', '0']) {
      batch = await saveVendorBatch(db, user.id, form({
        ...batchFields, batchId: batch.id, revision: batch.revision, document, shipped, received,
      }), 'delivery');
    }
    await deliver('D1', ['400', '20'], ['1000', '24']);

    const common = {
      vendorId: vendor.id, warehouseId: wh.id, supplierDocumentNumber: batch.number, createdById: user.id,
      shippingCostCents: 101, packagingCostCents: 0, processingCostCents: 0, taxAmountCents: 0,
      discountAmountCents: 0, note: null, attachments: [],
    };
    const created = await createPurchaseOrder(db, {
      ...common, vendorBatchId: batch.id, remindFromDate: new Date(),
      items: [
        { productId: bag.id, quantityGrams: 1000, rawAmountCents: 10001 },
        { productId: box.id, quantityGrams: 24, rawAmountCents: 24000 },
      ],
    });
    const reload = () => db.purchaseOrder.findUniqueOrThrow({
      where: { id: created.id },
      include: {
        items: { orderBy: { lineNumber: 'asc' } },
        receipt: { include: { items: true } }, receipts: { include: { items: true } },
      },
    });
    const order = await reload();
    assert.deepEqual(order.items.map(i => [i.productId, i.quantityGrams, i.unit]), [
      [bag.id, 1000, 'g'], [box.id, 24, '瓶'],
    ]);
    assert.equal(order.status, 'pending_receipt');
    assert.equal(order.receipt, null);
    assert.equal(order.receipts.length, 0);
    const warehouse = { warehouseId: wh.id };
    assert.equal(await db.inventoryBalance.count({ where: warehouse }), 0);
    assert.equal(await db.inventoryTransaction.count({ where: warehouse }), 0);
    for (const supplierDocumentNumber of [batch.number, 'Ｄ１']) {
      await assert.rejects(postPurchaseReceipt(db, {
        ...common, supplierDocumentNumber, submissionKey: randomUUID(), receiptDate: new Date(),
        items: [{ productId: bag.id, quantityGrams: 1000, rawAmountCents: 10001 }],
      }), /合併叫貨/);
    }

    async function planFor(grams: number, bottles: number) {
      const plan = await loadBatchReceipt(db, await reload(), user.id);
      assert.ok(plan?.version);
      assert.equal(plan.legacy, false);
      assert.equal(plan.batchId, batch.id);
      assert.equal(plan.lines.length, 2);
      const quantities = new Map(plan.lines.map(line => [line.lineId, line.quantityGrams]));
      assert.deepEqual(order.items.map(i => quantities.get(i.id)), [grams, bottles]);
      return { key: randomUUID(), lines: plan.lines, batchVersion: plan.version };
    }
    async function checkStock(grams: number, bottles: number, transactions: number) {
      const balances = await db.inventoryBalance.findMany({ where: warehouse });
      assert.equal(balances.length, 2);
      const byProduct = new Map(balances.map(row => [row.productId, [row.quantity, row.unit]]));
      assert.deepEqual(byProduct.get(bag.id), [grams, 'g']);
      assert.deepEqual(byProduct.get(box.id), [bottles, '瓶']);
      assert.equal(await db.inventoryTransaction.count({ where: warehouse }), transactions);
    }
    const first = await planFor(400, 20);
    const stale = /核對最新數量/;
    await assert.rejects(receivePurchaseOrder(db, order.id, user.id, { key: randomUUID(), lines: first.lines }), stale);
    // 401 g is within the purchase order but exceeds the batch's confirmed delivery.
    const excess = first.lines.map(line => line.lineId === order.items[0].id ? { ...line, quantityGrams: 401 } : line);
    await assert.rejects(receivePurchaseOrder(db, order.id, user.id, { ...first, key: randomUUID(), lines: excess }), stale);
    assert.equal(await db.inventoryTransaction.count({ where: warehouse }), 0);

    const submissions = [first, { ...first, key: randomUUID() }];
    const race = await Promise.allSettled(submissions.map(s => receivePurchaseOrder(db, order.id, user.id, s)));
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
    const index = race.findIndex(r => r.status === 'fulfilled');
    const winner = race[index];
    assert.ok(winner.status === 'fulfilled');
    assert.equal(winner.value.alreadyReceived, false);
    const replay = await receivePurchaseOrder(db, order.id, user.id, submissions[index]);
    assert.equal(replay.alreadyReceived, true);
    assert.equal(replay.receipt.id, winner.value.receipt.id);
    await assert.rejects(receivePurchaseOrder(db, order.id, user.id, {
      ...submissions[index], lines: excess,
    }), /內容不同/);
    assert.equal((await reload()).status, 'pending_receipt');
    await checkStock(400, 20, 2);
    await planFor(0, 0);

    await deliver('D2', ['600', '0']);
    const second = await planFor(600, 0);
    assert.notEqual(second.batchVersion, first.batchVersion);
    await assert.rejects(receivePurchaseOrder(db, order.id, user.id, {
      ...second, key: randomUUID(), batchVersion: first.batchVersion,
    }), stale);
    await checkStock(400, 20, 2);
    await receivePurchaseOrder(db, order.id, user.id, second);
    assert.equal((await reload()).status, 'pending_receipt');
    await checkStock(1000, 20, 3);

    await deliver('D3', ['0', '4']);
    const final = await planFor(0, 4);
    await receivePurchaseOrder(db, order.id, user.id, final);
    await checkStock(1000, 24, 4);
    const completed = await reload();
    assert.equal(completed.status, 'received');
    assert.equal(completed.receipts.length, 3);
    assert.equal(completed.receipts.reduce((sum, r) => sum + Number(r.totalAmount.mul(100)), 0), 34102);
    const items = await db.purchaseReceiptItem.findMany({
      where: { productId: { in: [bag.id, box.id] } }, include: { inventoryTransaction: true },
      orderBy: { quantityGrams: 'asc' },
    });
    assert.deepEqual(items.map(i => [
      i.sourceOrderItemId, i.inventoryTransaction.quantity, i.inventoryTransaction.unit, Number(i.rawAmount.mul(100)),
    ]), [
      [order.items[1].id, 4, '瓶', 4000], [order.items[1].id, 20, '瓶', 20000],
      [order.items[0].id, 400, 'g', 4000], [order.items[0].id, 600, 'g', 6001],
    ]);
    assert.equal(items.reduce((sum, i) => sum + Number(i.landedAmount.mul(100)), 0), 34102);
    assert.equal((await db.product.findUniqueOrThrow({ where: { id: box.id } })).averageCostPerGram, null);
  } finally {
    // CI disposes of the entire database and immutable ledger together.
    await db.$disconnect();
  }
});
