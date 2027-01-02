import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { madeToOrderDemand } from '../inventory/made-to-order';
import { outstandingDemand } from '../inventory/outstanding-demand';
import { shipmentInventoryAdvisories } from '../inventory/shipment-advisory';

const packs = ['FUR-0562', 'FUR-0563'] as const;

test('fresh 50g packs go into preparation, never finished-stock or reorder requirements', () => {
  for (const sku of packs) {
    const item = {
      quantity: 3, productId: sku, productName: sku, weightGrams: 50, variantKey: 'pack',
      product: { id: sku, sku, name: sku, category: 'treats', unit: 'g', inventorySourceProductId: null,
        priceTiers: [{ id: 'pack', weightGrams: 50, unit: 'g', unitQty: 1, bundleComponents: [] }],
        inventoryBalances: [{ quantity: -200, unit: 'g', lastCountedAt: null }] },
    };
    assert.deepEqual(shipmentInventoryAdvisories([item]), []);
    const demand = outstandingDemand([{ id: 'a', references: [], items: [item] }], []);
    assert.ok(demand.complete);
    assert.equal(demand.reserved.has(sku), false);
    const order = { id: 'a', orderNumber: 'test', status: 'confirmed', paymentStatus: 'paid',
      fulfillmentStatus: 'pending', omsStatus: 'READY', deletedAt: null, items: [item],
      shipments: [{ status: 'shipped', items: [{ ...item, quantity: 1 }] }] };
    assert.deepEqual(madeToOrderDemand([order]).rows.map(row => row.grams), [100]);
    assert.deepEqual(madeToOrderDemand([{ ...order, status: 'cancelled' }]).rows, []);
  }
});

const local = /^postgres(?:ql)?:\/\/[^/]+@(localhost|127\.0\.0\.1):\d+\/(ci|hq_bulk_test)(\?|$)/.test(process.env.DATABASE_URL ?? '');
test('Postgres | both cutlets, stock item, repeated dispatch, reversal and manual completion',
  { skip: !local }, async () => {
    const db = new PrismaClient();
    const rollback = new Error('test completed, roll back test rows');
    try {
      await assert.rejects(db.$transaction(async tx => {
        const wh = await tx.warehouse.upsert({ where: { code: 'WH-MAIN' }, update: {},
          create: { code: 'WH-MAIN', name: 'HQ test' } });
        const product = (sku: string, stock: boolean) => tx.product.create({
          data: { productId: randomUUID(), sku, name: sku, category: 'treats', unit: 'g', price: 1,
            priceTiers: { create: { weightGrams: 50, unit: 'g', price: 1 } },
            ...(stock ? { inventoryBalances: { create: { warehouseId: wh.id, quantity: 500,
              unit: 'g', lastCountedAt: new Date() } } } : {}) },
          include: { priceTiers: true },
        });
        const plain = await product(packs[0], false);
        const beef = await product(packs[1], false);
        const other = await product(randomUUID(), true);
        const freshIds = [plain.id, beef.id];
        const check = async (quantity: number) => {
          await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
          assert.equal(await tx.inventoryTransaction.count({ where: { productId: { in: freshIds } } }), 0);
          assert.equal(await tx.inventoryBalance.count({ where: { productId: { in: freshIds } } }), 0);
          const remaining = await tx.inventoryBalance.findUniqueOrThrow({
            where: { productId_warehouseId: { productId: other.id, warehouseId: wh.id } } });
          assert.equal(remaining.quantity, quantity);
          await tx.$executeRawUnsafe('SET CONSTRAINTS ALL DEFERRED');
        };
        const items = [plain, beef, other].map(p => ({
          productId: p.id, productName: p.name, sku: p.sku, variantKey: p.priceTiers[0].id,
          weightGrams: 50, unit: 'g', quantity: 2,
        }));
        const shipment = await tx.shipment.create({ data: {
          shipmentNumber: randomUUID(), type: 'customer_order', items: { create: items } } });
        const mark = (status: 'shipped' | 'delivered' | 'cancelled') =>
          tx.shipment.update({ where: { id: shipment.id }, data: { status } });
        await mark('shipped'); await check(400);
        await mark('shipped'); await check(400);
        await mark('delivered'); await check(400);
        await mark('cancelled'); await check(500);
        const order = await tx.order.create({ data: {
          orderNumber: randomUUID(), source: 'manual', subtotal: 4, total: 4,
          items: { create: items.slice(0, 2).map(p => ({ ...p, unitPrice: 1, subtotal: 2 })) } } });
        await tx.order.update({ where: { id: order.id }, data: { status: 'completed' } });
        await check(500);
        throw rollback;
      }, { timeout: 30000 }), (error: unknown) => error === rollback);
    } finally { await db.$disconnect(); }
  });
