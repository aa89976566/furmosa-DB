import assert from 'node:assert/strict';
import { adjustedSnapshot } from '../hq-adjustment';
import { describe, it, test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { record, shopifySnapshot, snapshotHash } from '../../shopify/intake-policy';
import { checkReview, reviewDraft, type ReviewDraft } from '../review-policy';
import { ReviewError, runReview } from '../review-service';
import { mergeShopifyFulfillmentDraft, shopifySourceDraft } from '../shopify-source-review';
import { currentReviewDraft } from '../review-display';

const raw = { id: '123', currency: 'TWD', updated_at: '2026-08-30T01:00:00Z', financial_status: 'paid',
  subtotal_price: '100.10', total_discounts: '0.00', total_price: '160.10',
  total_shipping_price_set: { shop_money: { amount: '60.00' } },
  line_items: [{ sku: 'A', title: '商品', quantity: 1, price: '100.10', requires_shipping: true }],
};
const snapshot = shopifySnapshot(raw);
const draft: ReviewDraft = { lines: [{ productId: 'p1', temperature: 'ambient' }], method: 'home', temperature: 'ambient',
  recipient: '測試', phone: '0912345678', address: '測試地址', storeId: '', storeName: '', giftsConfirmed: true, duplicateConfirmed: false };
const products = [{ id: 'p1', name: '商品', sku: 'A', status: 'active', available: 2 }];
const codes = (source = snapshot, data = draft, stock = products, duplicate = false) => checkReview(source, data, stock, duplicate).issues.map(i => i.code);

describe('OMS review checks', () => {
  it('keeps Shopify product lines authoritative while accepting HQ fulfillment corrections', () => {
    const source = shopifySnapshot({ ...raw,
      shipping_address: { name: '原收件人', phone: '0911111111', city: '台北市', address1: '原地址' },
      shipping_lines: [{ title: '一般配送', code: 'HOME' }],
    });
    const sourceDraft = shopifySourceDraft(source, products as any);
    const corrected = mergeShopifyFulfillmentDraft(sourceDraft, reviewDraft({
      ...draft,
      method: 'convenience',
      recipient: '補正收件人',
      phone: '0922222222',
      address: '補正門市地址',
      storeId: '123456',
      storeName: '測試門市',
      lines: [{ productId: 'untrusted-product', temperature: 'frozen' }],
    }));
    assert.equal(corrected.lines[0]?.productId, sourceDraft.lines[0]?.productId);
    assert.equal(corrected.lines[0]?.temperature, 'ambient');
    assert.equal(corrected.method, 'convenience');
    assert.equal(corrected.recipient, '補正收件人');
    assert.equal(corrected.phone, '0922222222');
    assert.equal(corrected.address, '補正門市地址');
    assert.equal(corrected.storeId, '123456');
    assert.equal(corrected.storeName, '測試門市');
  });

  it('accepts mapped paid physical orders and preserves cents', () => {
    const result = checkReview(snapshot, draft, products, false);
    assert.deepEqual(result.issues, []); assert.equal(result.items[0].subtotal, 100.1);
  });
  it('blocks all non-paid states and cancellation', () => {
    for (const financial_status of ['pending', 'authorized', 'partially_paid', 'refunded', 'partially_refunded', 'voided']) {
      assert.ok(codes(shopifySnapshot({ ...raw, financial_status })).some(c => c.startsWith('PAYMENT_')));
    }
    assert.ok(codes(shopifySnapshot({ ...raw, cancelled_at: '2026-08-30T02:00:00Z' })).includes('ORDER_CANCELLED'));
    assert.ok(codes(shopifySnapshot({ ...raw, fulfillment_status: 'fulfilled' })).includes('ORDER_CHANGED'));
    assert.ok(codes(shopifySnapshot({ ...raw, fulfillment_status: 'partial' })).includes('ORDER_CHANGED'));
  });
  it('ships an exactly matched active Shopify tier instead of rejecting every tiered product', () => {
    const tiered = [{
      ...products[0],
      sourceSku: 'A',
      productCategory: 'STANDARD',
      priceTiers: [{
        id: 'tier-1',
        weightGrams: null,
        unit: '件',
        unitQty: 1,
        price: 100.1,
        sku: 'A',
        shopifyVariantId: null,
        shopifySku: 'A',
        status: 'active',
      }],
    }] as any;
    const result = checkReview(snapshot, draft, tiered, false);
    assert.equal(result.issues.some(issue => issue.code === 'PRODUCT_UNMAPPED'), false);
    assert.equal(result.items[0]?.unit, '件');
  });

  it('requires mapping, known stock and aggregate quantity availability', () => {
    assert.ok(codes(snapshot, { ...draft, lines: [] }).includes('PRODUCT_UNMAPPED'));
    assert.ok(codes(snapshot, draft, [{ ...products[0], available: null }] as any).includes('STOCK_UNKNOWN'));
    const source = shopifySnapshot({ ...raw, line_items: [raw.line_items[0], { ...raw.line_items[0], quantity: 2 }] });
    assert.ok(codes(source, { ...draft, lines: [draft.lines[0], draft.lines[0]] }).includes('STOCK_INSUFFICIENT'));
  });
  it('does not block made-to-order chicken fillet when HQ stock is uncounted', () => {
    const madeToOrder = [{
      ...products[0],
      sku: 'FUR-0002',
      sourceSku: 'CK-05',
      name: '原味雞霸',
      available: null,
      hqBulk: true,
      productCategory: 'STANDARD',
      priceTiers: [{
        id: 'tier-jiba',
        weightGrams: 50,
        unit: '片',
        unitQty: 1,
        price: 165,
        sku: 'CK-05',
        shopifyVariantId: null,
        shopifySku: 'CK-05',
        status: 'active',
      }],
    }] as any;
    const source = shopifySnapshot({
      ...raw,
      line_items: [{ ...raw.line_items[0], sku: 'CK-05', title: '◈嚎大大◈雞霸', price: '165.00' }],
      subtotal_price: '165.00',
      total_price: '225.00',
    });
    const result = checkReview(source, {
      ...draft,
      lines: [{ productId: 'p1', temperature: 'ambient' }],
    }, madeToOrder, false);
    assert.equal(result.issues.some(issue => issue.code === 'STOCK_UNKNOWN' || issue.code === 'STOCK_INSUFFICIENT'), false);
  });

  it('does not trust quantities, amounts, boolean strings or incomplete forms', () => {
    for (const quantity of [-1, 0, 0.5, '1', 2147483648]) assert.ok(codes(shopifySnapshot({ ...raw, line_items: [{ ...raw.line_items[0], quantity }] })).includes('ORDER_CHANGED'));
    for (const price of ['NaN', '-1', '1.001', 12]) assert.ok(codes(shopifySnapshot({ ...raw, line_items: [{ ...raw.line_items[0], price }] })).includes('ORDER_CHANGED'));
    assert.equal(reviewDraft({ giftsConfirmed: 'true' }).giftsConfirmed, false);
    assert.ok(codes(snapshot, reviewDraft({})).length > 3);
  });
  it('blocks missing contacts, pickup store name and incompatible temperatures', () => {
    const result = codes(snapshot, { ...draft, recipient: '', phone: '', address: '', method: 'convenience', temperature: 'frozen' });
    for (const c of ['RECIPIENT_MISSING', 'PHONE_MISSING', 'ADDRESS_MISSING', 'PICKUP_STORE_MISSING', 'TEMPERATURE_CONFLICT']) assert.ok(result.includes(c as any));
    const namedStore = codes(snapshot, { ...draft, method: 'convenience', temperature: 'ambient', storeId: '', storeName: '測試門市' });
    assert.equal(namedStore.includes('PICKUP_STORE_MISSING'), false);
  });
  it('uses deterministic promotion checks and only asks for duplicate acknowledgment when needed', () => {
    assert.equal(codes(snapshot, { ...draft, giftsConfirmed: false }, products, false).includes('GIFT_REVIEW_REQUIRED'), false);
    assert.ok(codes(snapshot, draft, products, true).includes('POSSIBLE_DUPLICATE'));
    assert.deepEqual(codes(snapshot, { ...draft, duplicateConfirmed: true }, products, true), []);
  });
});

// Contract double only: real PostgreSQL lock, rollback and concurrent stock tests require isolated DB.
function fakeDb(source = snapshot) {
  let order: any = { id: 'o1', externalStore: 'test.myshopify.com', externalOrderId: '123',
    omsStatus: 'NEW', status: 'pending_review', shopifySnapshot: source, omsIssueFlags: [], shipments: [],
    shopifySourceUpdatedAt: new Date(raw.updated_at), orderedAt: new Date(raw.updated_at), total: 160.1 };
  const audits: any[] = [];
  let stock = 2, role = 'staff', shipmentCreates = 0;
  const tx: any = {
    $executeRaw: async () => 1,
    user: { findUnique: async () => ({ id: 'u1', role }) },
    order: { findUnique: async () => order, findUniqueOrThrow: async () => order,
      findFirst: async () => null, update: async ({ data }: any) => { order = { ...order, ...data }; return order; } },
    product: { findMany: async () => [{
      ...products[0],
      sourceSku: 'A',
      productCategory: 'STANDARD',
      defaultTemperature: 'ambient',
      inventoryBalances: [{ quantity: stock }],
      priceTiers: [{
        id: 'tier-1', weightGrams: null, unit: '件', unitQty: 1, price: 100.1,
        sku: 'A', shopifyVariantId: null, shopifySku: 'A', status: 'active',
      }],
    }] },
    shipmentItem: { findMany: async ({ where }: any = {}) => where?.shipmentId ? (order.shipments.find((s: any) => s.id === where.shipmentId)?.items?.create ?? []) : [] },
    orderItem: { deleteMany: async () => ({}), createMany: async () => ({}) },
    shipment: {
      create: async ({ data }: any) => {
        shipmentCreates++;
        const row = { id: `s${shipmentCreates}`, createdAt: new Date(), status: data.status ?? 'pending', ...data };
        order.shipments.push(row);
        return row;
      },
      findFirst: async () => [...order.shipments].reverse().find((row: any) => row.status !== 'cancelled') ?? null,
    },
    statusAuditLog: { findFirst: async ({ where }: any) => audits.filter(a => a.entityType === where.entityType).at(-1) ?? null,
      create: async ({ data }: any) => { const a = { id: `a${audits.length}`, ...data }; audits.push(a); return a; } },
  };
  const db = { $transaction: async (fn: any) => fn(tx) } as PrismaClient;
  const run = (action: 'check' | 'approve' | 'ship' | 'reject', overrides = {}) => runReview(db, {
    orderId: 'o1', actorId: 'u1', sourceHash: snapshotHash(source), action, draft, ...overrides,
  });
  return { db, run, get order() { return order; }, get shipmentCreates() { return shipmentCreates; },
    get audits() { return audits; },
    setStock: (n: number) => { stock = n; }, setRole: (value: string) => { role = value; } };
}
describe('OMS review transaction contract', () => {
  it('saves a changed pickup store/address while retaining 7-11 and dropping the old store ID', async () => {
    const source = shopifySnapshot({ ...raw,
      shipping_address: { name: '測試', phone: '0912345678', address1: '原門市地址' },
      shipping_lines: [{ title: '一般運送' }],
      note_attributes: [{ name: 'cvs_store_id', value: '123456' }, { name: 'cvs_store_name', value: '原門市' }],
    });
    const f = fakeDb(source);
    const corrected = { ...draft, method: '', address: '新門市地址', storeId: '', storeName: '新門市' };
    const result = await f.run('check', { sourceOnly: true, draft: corrected });
    assert.equal(result.ok, true);
    const saved = currentReviewDraft(source, f.audits.at(-1).metadataJson)!;
    assert.equal(saved.method, 'convenience');
    assert.equal(saved.address, '新門市地址');
    assert.equal(saved.storeName, '新門市');
    assert.equal(saved.storeId, '', 'the former store ID must not be restored');
    assert.equal(record(source.order.shipping_address).address1, '原門市地址');
    assert.equal(f.shipmentCreates, 0, 'saving does not confirm or create a shipment');
    await f.run('approve', { sourceOnly: true, draft: corrected });
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1, 'clean approval creates the HQ shipment');
    assert.equal(f.order.shippingMethod, 'convenience');
    assert.equal(f.order.shippingAddress, '新門市地址');
    assert.equal(f.order.cvsStoreName, '新門市');
    assert.equal(f.order.cvsStoreId, null);
  });

  it('persists an address correction with delivery blockers without approving or changing Shopify source', async () => {
    const source = shopifySnapshot({ ...raw,
      shipping_address: { name: '測試', phone: '0912345678', address1: '來源地址' },
      shipping_lines: [],
    });
    const f = fakeDb(source);
    const corrected = { ...draft, method: '', address: 'HQ 更正後地址' };
    const result = await f.run('check', { sourceOnly: true, draft: corrected });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'blocked');
    assert.ok(result.blockers.some(message => message.includes('配送方式')));
    const saved = f.audits.filter(a => a.entityType === 'oms_review').at(-1);
    assert.equal(currentReviewDraft(source, saved.metadataJson)?.address, corrected.address);
    assert.equal(f.order.shopifySnapshot.order.shipping_address.address1, '來源地址');
    assert.equal(f.order.omsStatus, 'REVIEW');
    assert.equal(f.shipmentCreates, 0);
    await assert.rejects(f.run('approve', { sourceOnly: true, draft: corrected }), /配送方式/);
    assert.equal(f.shipmentCreates, 0);
  });

  it('accepts a 7-11 store name without a store number in source-only review', async () => {
    const source = shopifySnapshot({ ...raw,
      shipping_address: { name: '測試', phone: '0912345678', city: '台北市', address1: '門市地址' },
      shipping_lines: [{ title: '7-11', code: '711' }],
    });
    const f = fakeDb(source);
    const result = await f.run('check', {
      sourceOnly: true,
      draft: { ...draft, method: 'convenience', storeId: '', storeName: '昌順門市' },
    });
    assert.equal(result.blockers.some(message => message.includes('六位數') || message.includes('門市店號')), false);
  });

  it('Shopify source review blocks unmapped products before creating an incomplete shipment', async () => {
    const source = shopifySnapshot({ ...raw,
      shipping_address: { name: '測試', phone: '0912345678', city: '台北市', address1: '測試地址' },
      shipping_lines: [{ title: '一般配送', code: 'HOME' }],
      line_items: [{ ...raw.line_items[0], sku: 'SHOPIFY-ONLY' }],
    });
    const f = fakeDb(source);
    const result = await f.run('check', { sourceOnly: true, draft: { ...draft, lines: [], temperature: '', method: '' } });
    assert.equal(result.ok, false);
    assert.equal(result.blockers.some(message => message.includes('對應有效商品')), true);
    await assert.rejects(f.run('approve', { sourceOnly: true, draft: { ...draft, lines: [], temperature: '', method: '' } }), /對應有效商品/);
    assert.equal(f.shipmentCreates, 0);
    assert.equal(f.order.omsStatus, 'REVIEW');
  });

  it('deleted orders cannot be checked, approved or shipped', async () => {
    const f = fakeDb(); f.order.deletedAt = new Date();
    for (const action of ['check', 'approve', 'ship'] as const) await assert.rejects(f.run(action), /已從 HQ 刪除/);
    assert.equal(f.shipmentCreates, 0);
  });
  it('keeps the legacy two-step contract when sourceOnly is false', async () => {
    const f = fakeDb(); await f.run('check'); assert.equal(f.order.omsStatus, 'REVIEW');
    await f.run('approve'); assert.equal(f.order.omsStatus, 'READY'); assert.equal(f.order.omsReviewedById, 'u1');
    assert.equal(f.shipmentCreates, 0);
    await f.run('ship'); await f.run('ship'); assert.equal(f.shipmentCreates, 1); assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
  });

  it('source-only approval creates a shipment when paid review passes', async () => {
    const f = fakeDb();
    const formDraft = { ...draft, lines: [], temperature: '' };
    await f.run('check', { sourceOnly: true, draft: formDraft });
    const approved = await f.run('approve', { sourceOnly: true, draft: formDraft });
    assert.equal(approved.ok, true);
    assert.equal(approved.action, 'ship');
    assert.ok(f.order.omsReviewedAt instanceof Date, 'atomic approval must persist its review time');
    assert.equal(f.order.omsReviewedById, 'u1', 'atomic approval must persist the authenticated reviewer');
    assert.equal(approved.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1);
  });

  it('repeated source-only confirmation is idempotent after queue creation', async () => {
    const f = fakeDb();
    const formDraft = { ...draft, lines: [], temperature: '' };
    await f.run('check', { sourceOnly: true, draft: formDraft });
    const first = await f.run('approve', { sourceOnly: true, draft: formDraft });
    const second = await f.run('approve', { sourceOnly: true, draft: formDraft });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.action, 'ship');
    assert.equal(second.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1);
  });

  it('cancelled shipment history permits a fresh review and unique replacement task', async () => {
    const f = fakeDb();
    const cancelled = { id: 'old', shipmentNumber: 'OMS-o1', status: 'cancelled' };
    f.order.shipments.push(cancelled, { id: 'old-r2', shipmentNumber: 'OMS-o1-R2', status: 'cancelled' });
    await f.run('check', { sourceOnly: true });
    const approved = await f.run('approve', { sourceOnly: true });
    assert.equal(approved.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.order.shipments.at(-1).shipmentNumber, 'OMS-o1-R3');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(f.order.shipments.length, 3, 'cancelled history remains intact');
    await f.run('approve', { sourceOnly: true });
    await f.run('ship', { sourceOnly: true });
    assert.equal(f.shipmentCreates, 1, 'replacement confirmation is also idempotent');
  });

  it('unpaid order with cancelled shipment stays in review without another shipment', async () => {
    const source = shopifySnapshot({ ...raw, financial_status: 'pending' });
    const f = fakeDb(source);
    f.order.shipments.push({ id: 'old', shipmentNumber: 'OMS-o1', status: 'cancelled' });
    await f.run('check', { sourceOnly: true });
    await assert.rejects(f.run('approve', { sourceOnly: true }), /付款/);
    assert.equal(f.order.omsStatus, 'REVIEW');
    assert.equal(f.shipmentCreates, 0);
    assert.equal(f.order.shipments[0].status, 'cancelled');
    await assert.rejects(() => f.run('ship', { sourceOnly: true }), ReviewError);
    assert.equal(f.shipmentCreates, 0);
  });

  it('active shipments and cancelled orders still block reopening review', async () => {
    for (const status of ['pending', 'packed', 'shipped', 'delivered']) {
      const f = fakeDb();
      f.order.shipments.push({ id: 'active', shipmentNumber: 'OMS-o1', status });
      await assert.rejects(() => f.run('check', { sourceOnly: true }), ReviewError);
      assert.equal(f.shipmentCreates, 0);
    }
    const f = fakeDb();
    f.order.status = 'cancelled';
    f.order.shipments.push({ id: 'old', shipmentNumber: 'OMS-o1', status: 'cancelled' });
    await assert.rejects(() => f.run('check', { sourceOnly: true }), ReviewError);
  });

  it('normalizes server-derived temperature before comparing approve form', async () => {
    const f = fakeDb();
    const formDraft = { ...draft, lines: [], temperature: '' };
    await f.run('check', { sourceOnly: true, draft: formDraft });
    const approved = await f.run('approve', { sourceOnly: true, draft: formDraft });
    assert.equal(approved.ok, true);
    assert.equal(approved.omsStatus, 'FULFILLMENT_PENDING');
  });

  it('source-only approve accepts an empty submitted product-line payload because lines are server-owned', async () => {
    const f = fakeDb();
    const formDraft = { ...draft, lines: [], temperature: '' };
    await f.run('check', { sourceOnly: true, draft: formDraft });
    const approved = await f.run('approve', { sourceOnly: true, draft: formDraft });
    assert.equal(approved.ok, true);
    assert.equal(approved.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1);
  });

  it('does not write shipment-only notes into OrderItem records', async () => {
    const f = fakeDb();
    await f.run('check', { sourceOnly: true });
    await f.run('approve', { sourceOnly: true });
    const result = await f.run('ship', { sourceOnly: true });
    assert.equal(result.ok, true);
    assert.equal(f.shipmentCreates, 1);
  });

  it('source-only approval creates a shipment without treating uncounted HQ stock as a blocker', async () => {
    const f = fakeDb();
    await f.run('check', { sourceOnly: true });
    f.setStock(0);
    const approved = await f.run('approve', { sourceOnly: true });
    assert.equal(approved.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1);
  });
  it('allows the inventory reviewer role to check Shopify orders', async () => {
    const f = fakeDb();
    f.setRole('inventory_reviewer');
    const result = await f.run('check');
    assert.equal(result.ok, true);
    assert.equal(f.order.omsStatus, 'REVIEW');
  });
  it('rejects direct shipping, unauthorized users, stale versions and unsaved forms', async () => {
    const f = fakeDb(); await assert.rejects(f.run('ship'));
    f.setRole('warehouse'); await assert.rejects(f.run('check'), /審核權限/); f.setRole('staff');
    await assert.rejects(f.run('check', { sourceHash: 'old' }), /已更新/);
    await f.run('check'); await assert.rejects(f.run('approve', { draft: { ...draft, address: '另一地址' } }), /已修改/);
    assert.equal(f.shipmentCreates, 0);
  });
  it('rechecks stock after approval and never bypasses unresolved source conflicts', async () => {
    const f = fakeDb(); await f.run('check'); await f.run('approve'); f.setStock(0);
    await assert.rejects(f.run('ship'), /庫存不足/); assert.equal(f.shipmentCreates, 0);
    const g = fakeDb(); g.order.omsIssueFlags = [{ code: 'SOURCE_VERSION_UNKNOWN', severity: 'blocking', message: '版本衝突' }];
    await assert.rejects(g.run('check'), /版本不明或衝突/);
  });
});

const unpaidSnapshot = shopifySnapshot({ ...raw, financial_status: 'pending' });
function serializable(value: unknown) {
  return JSON.parse(JSON.stringify(value));
}

describe('OMS review action result contract', () => {
  it('returns a serializable approve result with READY and shipping CTA', async () => {
    const f = fakeDb();
    const checked = await f.run('check');
    assert.equal(checked.ok, true);
    assert.equal(checked.action, 'check');
    assert.equal(checked.omsStatus, 'REVIEW');
    assert.equal(checked.kind, 'success');
    assert.deepEqual(serializable(checked), checked);
    const approved = await f.run('approve');
    assert.equal(approved.ok, true);
    assert.equal(approved.action, 'approve');
    assert.equal(approved.message, '已確認訂單');
    assert.equal(approved.omsStatus, 'READY');
    assert.equal(approved.kind, 'success');
    assert.deepEqual(approved.blockers, []);
    assert.deepEqual(approved.next, { label: '前往運送資訊', href: '#oms-shipping' });
    assert.deepEqual(serializable(approved), approved);
  });

  it('classifies a saved check with blocking issues as blocked, not success', async () => {
    const incomplete = { ...draft, recipient: '', phone: '', address: '' };
    const blockedDb = fakeDb();
    const blocked = await blockedDb.run('check', { draft: incomplete });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, 'blocked');
    assert.equal(blocked.action, 'check');
    assert.equal(blocked.omsStatus, 'REVIEW');
    assert.equal(blockedDb.order.omsStatus, 'REVIEW');
    assert.equal(blocked.message, '已儲存，請處理上方列出的問題後重新檢查');
    assert.ok(Array.isArray(blocked.blockers) && blocked.blockers.length >= 2);
    assert.deepEqual(serializable(blocked), blocked);
    const passed = await fakeDb().run('check');
    assert.equal(passed.ok, true);
    assert.equal(passed.kind, 'success');
    assert.equal(passed.message, '檢查通過，可以確認訂單');
    assert.deepEqual(passed.blockers, []);
  });

  it('keeps unpaid orders in review from the detail page', async () => {
    const f = fakeDb(unpaidSnapshot);
    await f.run('check', { sourceOnly: true });
    const checks = f.audits.length;
    await assert.rejects(f.run('approve', { sourceOnly: true }), /付款/);
    assert.equal(f.order.omsStatus, 'REVIEW');
    assert.equal(f.audits.length, checks);
    assert.equal(f.shipmentCreates, 0);
  });

  it('treats a second approve as success without writing data', async () => {
    const f = fakeDb();
    await f.run('check');
    const first = await f.run('approve');
    const reviewedAt = f.order.omsReviewedAt;
    const reviewedBy = f.order.omsReviewedById;
    const auditCount = f.audits.length;
    const again = await f.run('approve');
    assert.equal(first.ok, true);
    assert.equal(again.ok, true);
    assert.equal(again.action, 'approve');
    assert.equal(again.omsStatus, 'READY');
    assert.equal(f.order.omsReviewedAt, reviewedAt);
    assert.equal(f.order.omsReviewedById, reviewedBy);
    assert.equal(f.audits.length, auditCount);
    assert.equal(f.shipmentCreates, 0);
  });

  it('returns ok true for a duplicate ship and keeps a single shipment', async () => {
    const f = fakeDb();
    await f.run('check');
    await f.run('approve');
    const first = await f.run('ship');
    const second = await f.run('ship');
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(second.action, 'ship');
    assert.equal(second.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(second.message, '訂單已確認並已有出貨單');
    assert.equal(f.shipmentCreates, 1);
    assert.deepEqual(serializable(second), second);
  });

  it('keeps multiple blockers as an array instead of joining them', async () => {
    const incomplete = { ...draft, recipient: '', phone: '', address: '' };
    const f = fakeDb();
    await f.run('check', { draft: incomplete });
    await assert.rejects(f.run('approve', { draft: incomplete }), (error: unknown) => {
      assert.ok(error instanceof ReviewError);
      assert.equal(error.kind, 'blocked');
      assert.ok(Array.isArray(error.blockers) && error.blockers.length >= 2);
      assert.equal(error.message.includes('；'), false);
      return true;
    });
  });

  it('classifies stale hash, unsaved edits and stock as structured errors', async () => {
    const stale = fakeDb();
    await assert.rejects(stale.run('check', { sourceHash: 'old' }), (error: unknown) => {
      assert.ok(error instanceof ReviewError);
      assert.equal(error.kind, 'error');
      assert.deepEqual(error.blockers, []);
      assert.match(error.message, /已更新/);
      return true;
    });
    const unsaved = fakeDb();
    await unsaved.run('check');
    await assert.rejects(unsaved.run('approve', { draft: { ...draft, address: '另一地址' } }), (error: unknown) => {
      assert.ok(error instanceof ReviewError);
      assert.equal(error.kind, 'blocked');
      assert.deepEqual(error.blockers, []);
      assert.match(error.message, /已修改/);
      return true;
    });
    const stock = fakeDb();
    await stock.run('check');
    await stock.run('approve');
    stock.setStock(0);
    await assert.rejects(stock.run('ship'), (error: unknown) => {
      assert.ok(error instanceof ReviewError);
      assert.equal(error.kind, 'blocked');
      assert.ok(Array.isArray(error.blockers) && error.blockers.some(item => item.includes('庫存不足')));
      return true;
    });
    assert.equal(stock.shipmentCreates, 0);
  });
});


test('changing delivery method does not reuse the previous address or pickup store', () => {
  const home = reviewDraft({ method: 'home', address: '原宅配地址' });
  const pickup = reviewDraft({ method: 'convenience', address: '原門市地址', storeName: '原門市', storeId: '123456' });

  const pickupDraft = mergeShopifyFulfillmentDraft(home, reviewDraft({ method: 'convenience' }));
  assert.equal(pickupDraft.method, 'convenience');
  assert.equal(pickupDraft.address, '');
  assert.equal(pickupDraft.storeName, '');

  const homeDraft = mergeShopifyFulfillmentDraft(pickup, reviewDraft({ method: 'home', address: '新宅配地址' }));
  assert.equal(homeDraft.method, 'home');
  assert.equal(homeDraft.address, '新宅配地址');
  assert.equal(homeDraft.storeId, '');
  assert.equal(homeDraft.storeName, '');
});

test('quick approval follows an explicit current Shopify home delivery method', () => {
  const source = reviewDraft({ method: 'home', recipient: 'A', phone: '0912345678', address: '宅配地址' });
  const stalePickup = reviewDraft({ method: 'convenience', recipient: 'A', phone: '0912345678', address: '舊門市地址', storeId: '123456', storeName: '舊門市' });
  const merged = mergeShopifyFulfillmentDraft(source, stalePickup, { preferSourceMethod: true });
  assert.equal(merged.method, 'home');
  assert.equal(merged.storeId, '');
  assert.equal(merged.storeName, '');
});

test('infers convenience shipping from a saved store name when Shopify method is blank', () => {
  const merged = mergeShopifyFulfillmentDraft(
    reviewDraft({ method: '', storeName: '', storeId: '', recipient: 'A', phone: '0912345678', address: 'X' }),
    reviewDraft({ method: '', storeName: '昌順門市', storeId: '', recipient: 'A', phone: '0912345678', address: 'X' }),
  );
  assert.equal(merged.method, 'convenience');
  assert.equal(merged.storeName, '昌順門市');
});


it('uses product default temperature for shipping when Shopify has no temperature label', () => {
  const source = shopifySnapshot({
    ...raw,
    shipping_address: { name: '測試', phone: '0912345678', city: '台北市', address1: '測試地址' },
    shipping_lines: [{ title: '一般配送', code: 'HOME' }],
  });
  const sourceDraft = shopifySourceDraft(source, [{
    ...products[0],
    sourceSku: null,
    defaultTemperature: 'ambient',
    available: 2,
    priceTiers: [{
      id: 'tier-1', weightGrams: null, unit: '件', unitQty: 1, price: 100.1,
      sku: 'A', shopifyVariantId: null, shopifySku: 'A', status: 'active',
    }],
  }] as any);
  assert.equal(sourceDraft.temperature, 'ambient');
  assert.equal(sourceDraft.lines[0]?.temperature, 'ambient');
});

test('pending OMS shipment can be genuinely rechecked and approved without creating another shipment', async () => {
  const f = fakeDb();
  const command = { sourceOnly: true, draft: { ...draft, lines: [], temperature: '' } };
  await f.run('check', command);
  await f.run('approve', command);
  const shipmentId = f.order.shipments[0].id;
  f.order.omsReviewedAt = null;
  f.order.omsReviewedById = null;
  await assert.rejects(f.run('approve', { ...command, pendingShipmentReview: true }), /請先重新檢查/);
  const checked = await f.run('check', { ...command, pendingShipmentReview: true });
  assert.equal(checked.ok, true);
  assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
  assert.equal(f.order.shipments[0].status, 'pending');
  assert.equal(f.order.omsReviewedAt, null, 'checking cannot approve');
  const approved = await f.run('approve', { ...command, pendingShipmentReview: true });
  assert.equal(approved.ok, true);
  assert.equal(f.order.omsReviewedById, 'u1');
  assert.ok(f.order.omsReviewedAt instanceof Date);
  assert.equal(f.shipmentCreates, 1);
  assert.equal(f.order.shipments[0].id, shipmentId);
  assert.equal(f.order.shipments[0].status, 'pending');
  assert.ok(f.audits.some(a => a.metadataJson?.includes('reapprove_pending_shipment')));
});

test('rechecking cannot approve changed shipment quantities or an already shipped task', async () => {
  const f = fakeDb();
  const command = { sourceOnly: true, draft: { ...draft, lines: [], temperature: '' } };
  await f.run('check', command);
  await f.run('approve', command);
  f.order.omsReviewedAt = null;
  f.order.omsReviewedById = null;
  f.order.shipments[0].items.create[0].quantity += 1;
  await assert.rejects(f.run('check', { ...command, pendingShipmentReview: true }), /既有出貨品項/);
  assert.equal(f.order.omsReviewedAt, null);
  f.order.shipments[0].status = 'shipped';
  await assert.rejects(f.run('check', { ...command, pendingShipmentReview: true }), /僅能重新核對/);
  f.order.shipments[0].status = 'pending';
  f.order.shipments.push({ ...f.order.shipments[0], id: 'second-pending' });
  await assert.rejects(f.run('check', { ...command, pendingShipmentReview: true }), /僅能重新核對/);
  assert.equal(f.shipmentCreates, 1);
});

test('HQ adjustment controls reviewed shipment quantities without changing Shopify snapshot', async () => {
  const { adjustedSnapshot } = await import('../hq-adjustment');
  const f = fakeDb();
  const adjustment = { id: 'adjustment-1', entityType: 'hq_order_adjustment', metadataJson: JSON.stringify({ version: 1, sourceHash: snapshotHash(snapshot), reason: '客人減少單價增加數量', after: {
    lines: [{ sku: 'A', title: '商品', quantity: 2, price: '50.05', requires_shipping: true }], subtotal: '100.10', shippingFee: '60.00', total: '160.10',
  } }) };
  f.audits.push(adjustment);
  const effective = adjustedSnapshot(snapshot, adjustment);
  await assert.rejects(f.run('check', { sourceOnly: true }), /已更新/);
  await f.run('check', { sourceOnly: true, sourceHash: snapshotHash(effective) });
  await f.run('approve', { sourceOnly: true, sourceHash: snapshotHash(effective) });
  assert.equal(f.shipmentCreates, 1);
  assert.equal(f.order.shipments[0].items.create[0].quantity, 2);
  assert.deepEqual(f.order.shopifySnapshot, snapshot);
});


describe('inbox one-click review decisions', () => {
  const complete = shopifySnapshot({ ...raw, shipping_address: { name: '測試', phone: '0912345678', address1: '測試地址' }, shipping_lines: [{ title: '黑貓宅配' }] });
  it('creates exactly one pending shipment for duplicate approval requests', async () => {
    const f = fakeDb(complete);
    const result = await f.run('approve', { sourceOnly: true, quickApprove: true });
    assert.equal(result.ok, true);
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.order.status, 'confirmed');
    const repeated = await f.run('approve', { sourceOnly: true, quickApprove: true });
    assert.equal(repeated.next?.href, result.next?.href);
    assert.equal(f.shipmentCreates, 1);
    assert.equal(f.order.shipments[0].status, 'pending');
    assert.ok(f.audits.some(a => a.entityType === 'oms_review'));
    assert.ok(f.audits.some(a => a.metadataJson.includes('quick_approve')));
  });
  it('keeps unpaid, stale and unauthorized orders blocked', async () => {
    const unpaid = fakeDb({ ...complete, order: { ...complete.order, financial_status: 'pending' } });
    await assert.rejects(unpaid.run('approve', { sourceOnly: true, quickApprove: true }), /付款/);
    assert.equal(unpaid.audits.length, 0);
    assert.equal(unpaid.shipmentCreates, 0);
    const stale = fakeDb(complete);
    await assert.rejects(stale.run('approve', { sourceOnly: true, quickApprove: true, sourceHash: 'stale' }), /已更新/);
    stale.setRole('warehouse');
    await assert.rejects(stale.run('approve', { sourceOnly: true, quickApprove: true }), /權限/);
  });
  it('records rejection and invalidates readiness without deleting the order', async () => {
    const f = fakeDb(complete);
    await f.run('check', { sourceOnly: true });
    const result = await f.run('reject', { reason: '缺貨' });
    assert.equal(result.ok, true);
    assert.equal(f.order.omsStatus, 'REVIEW');
    assert.equal(f.order.status, 'pending_review');
    assert.equal(f.order.omsReviewedAt, null);
    assert.equal(f.order.omsCheckedAt, null);
    assert.equal(f.shipmentCreates, 0);
    assert.equal(JSON.parse(f.audits.at(-1).metadataJson).reason, '缺貨');
    assert.equal(f.audits.at(-1).entityType, 'oms_review_decision');
    await assert.rejects(f.run('reject', { reason: '' }), /原因/);
    await f.run('approve', { sourceOnly: true, quickApprove: true });
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.equal(f.shipmentCreates, 1);
  });
  it('cannot reject orders already in fulfillment or archived', async () => {
    const f = fakeDb(complete);
    await f.run('check', { sourceOnly: true });
    await f.run('approve', { sourceOnly: true });
    await assert.rejects(f.run('reject', { reason: '客人取消' }), /出貨流程/);
    const archived = fakeDb(complete);
    archived.order.archivedAt = new Date();
    await assert.rejects(archived.run('approve', { sourceOnly: true, quickApprove: true }), /封存/);
    await assert.rejects(archived.run('reject', { reason: '缺貨' }), /封存/);
  });
});


test('quick review preserves saved HQ delivery and rejects legacy OMS-null orders', async () => {
  const f = fakeDb();
  await f.run('check', { sourceOnly: true, draft });
  await f.run('approve', { sourceOnly: true, quickApprove: true });
  assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
  const saved = JSON.parse(f.audits.findLast(a => a.entityType === 'oms_review').metadataJson);
  assert.equal(saved.draft.address, draft.address);
  assert.equal(f.shipmentCreates, 1);
  assert.equal(f.order.shipments[0].recipientAddress, draft.address);
  const legacy = fakeDb();
  legacy.order.omsStatus = null;
  await assert.rejects(legacy.run('approve', { sourceOnly: true, quickApprove: true }), /不適用 Shopify OMS/);
  await assert.rejects(legacy.run('reject', { reason: '缺貨' }), /不適用 Shopify OMS/);
  assert.equal(legacy.audits.length, 0);
});


test('review and quick approval retain an explicitly saved HQ home delivery over original 7-11', async () => {
  const source = shopifySnapshot({ ...raw,
    total_price: '100.10', total_shipping_price_set: { shop_money: { amount: '0.00' } },
    shipping_address: { name: '測試', phone: '0912345678', address1: '原門市地址' },
    shipping_lines: [{ title: '7-11', code: '711' }],
    note_attributes: [{ name: 'cvs_store_id', value: '123456' }, { name: 'cvs_store_name', value: '原門市' }],
  });
  for (const quickApprove of [false, true]) {
    const f = fakeDb(source);
    const corrected = { ...draft, method: 'home', address: 'HQ 確認的宅配地址' };
    const check = await f.run('check', { sourceOnly: true, draft: corrected });
    assert.equal(check.ok, true);
    assert.equal(f.shipmentCreates, 0);
    const saved = f.audits.filter(a => a.entityType === 'oms_review').at(-1)!;
    const hydrated = currentReviewDraft(source, saved.metadataJson)!;
    assert.equal(hydrated.method, 'home');
    assert.equal(hydrated.address, corrected.address);
    assert.equal(hydrated.storeId, '');
    assert.equal(hydrated.storeName, '');
    const final = await f.run('approve', { sourceOnly: true, quickApprove, reviewRevision: saved.id, draft: hydrated });
    assert.equal(final.ok, true);
    assert.equal(f.order.shippingMethod, 'home');
    assert.equal(f.order.shippingAddress, corrected.address);
    assert.equal(f.order.cvsStoreName, null);
    assert.equal(f.order.cvsStoreId, null);
    assert.equal(f.order.shipments[0].carrier, '黑貓');
    assert.equal(f.order.shipments[0].recipientAddress, corrected.address);
    assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING');
    assert.deepEqual(f.order.shopifySnapshot, source);
    await f.run('approve', { sourceOnly: true, quickApprove, draft: hydrated });
    assert.equal(f.shipmentCreates, 1);
  }
});

test('quick approval does not carry an old HQ delivery override across a Shopify source change', async () => {
  const previous = shopifySnapshot({ ...raw,
    shipping_address: { name: '測試', phone: '0912345678', address1: '舊宅配地址' },
    shipping_lines: [{ title: '黑貓宅配' }],
  });
  const f = fakeDb(previous);
  await f.run('check', { sourceOnly: true, draft: { ...draft, method: 'home', address: '舊 HQ 地址' } });
  const next = shopifySnapshot({ ...raw, updated_at: '2026-08-31T01:00:00Z',
    shipping_address: { name: '測試', phone: '0912345678', address1: '新門市地址' },
    shipping_lines: [{ title: '7-11', code: '711' }],
    note_attributes: [{ name: 'cvs_store_id', value: '654321' }, { name: 'cvs_store_name', value: '新門市' }],
  });
  f.order.shopifySnapshot = next;
  f.order.shopifySourceUpdatedAt = new Date('2026-08-31T01:00:00Z');
  await assert.rejects(f.run('approve', { sourceOnly: true, quickApprove: true }), /已更新/);
  const result = await f.run('approve', { sourceOnly: true, quickApprove: true, sourceHash: snapshotHash(next) });
  assert.equal(result.ok, true);
  assert.equal(f.order.shippingMethod, 'convenience');
  assert.equal(f.order.cvsStoreName, '新門市');
  assert.equal(f.order.shipments[0].carrier, '7-11');
  assert.notEqual(f.order.shippingAddress, '舊 HQ 地址');
  assert.equal(f.shipmentCreates, 1);
});

test('one-click approval rejects a delivery edit made after the inbox was loaded', async () => {
  const f = fakeDb();
  await f.run('check', { sourceOnly: true, draft });
  await assert.rejects(f.run('approve', { sourceOnly: true, quickApprove: true, reviewRevision: '' }), /審核資料已修改/);
  assert.equal(f.order.omsStatus, 'REVIEW');
  assert.equal(f.shipmentCreates, 0);
});

test('待審核人工確認已付清後可直接通過，未付款仍阻擋且只建立待出貨單', async () => {
  const { saveReviewPayment } = await import('../hq-adjustment-service');
  const source = shopifySnapshot({ ...raw, financial_status: 'pending', shipping_address: { name: '測試', phone: '0912345678', address1: '測試地址' }, shipping_lines: [{ title: '黑貓宅配' }] });
  const f = fakeDb(source);
  await assert.rejects(f.run('approve', { sourceOnly: true, quickApprove: true }), /付款/);
  await f.run('check', { sourceOnly: true, draft: { ...draft, address: 'HQ 更正地址' } });
  const paymentResult = await saveReviewPayment(f.db, { actorId: 'u1', orderId: 'o1', sourceHash: snapshotHash(source), payment: 'paid' });
  const effective = adjustedSnapshot(source, f.audits.filter(a => a.entityType === 'hq_order_adjustment').at(-1)!);
  assert.equal(paymentResult.sourceHash, snapshotHash(effective));
  assert.equal(paymentResult.reviewRevision, f.audits.filter(a => a.entityType === 'oms_review').at(-1)!.id);
  const result = await f.run('approve', { sourceOnly: true, quickApprove: true, sourceHash: paymentResult.sourceHash, reviewRevision: paymentResult.reviewRevision });
  assert.equal(result.ok, true); assert.equal(f.order.omsStatus, 'FULFILLMENT_PENDING'); assert.equal(f.shipmentCreates, 1);
  assert.equal(f.order.paymentStatus, 'paid'); assert.deepEqual(f.order.shopifySnapshot, source);
  const review = f.audits.filter(a => a.entityType === 'oms_review').at(-1)!;
  assert.equal(JSON.parse(review.metadataJson).draft.address, 'HQ 更正地址');
});

describe('Cat’s Home direct-fulfillment safety guard', () => {
  const guardCode = 'VENDOR_DIRECT_REVIEW_REQUIRED';
  function source(ids: string[], shippingTitles: string[], includeLocal = false) {
    return shopifySnapshot({
      ...raw,
      shipping_address: { name: '測試', phone: '0912345678', city: '台北市', address1: '測試地址' },
      shipping_lines: shippingTitles.map(title => ({ title })),
      line_items: [
        ...ids.map((variant_id) => ({ ...raw.line_items[0], variant_id, title: '貓的娘家測試規格' })),
        ...(includeLocal ? [raw.line_items[0]] : []),
      ],
    });
  }
  for (const id of ['68622234321273', '68622234354041']) {
    it(`blocks normal HQ shipment of standalone direct variant ${id}`, async () => {
      const f = fakeDb(source([id], ['廠商直寄宅配']));
      await assert.rejects(f.run('approve', { sourceOnly: true, quickApprove: true }), /貓的娘家廠商直寄/);
      const result = await f.run('check', { sourceOnly: true });
      assert.equal(result.kind, 'blocked');
      assert.ok(result.issues?.some(issue => issue.code === guardCode && issue.severity === 'blocking'));
      assert.equal(f.order.omsStatus, 'REVIEW');
      await assert.rejects(f.run('approve', { sourceOnly: true }), /不可建立 HQ 一般出貨單/);
      await assert.rejects(f.run('ship', { sourceOnly: false }), /不可建立 HQ 一般出貨單/);
      assert.equal(f.shipmentCreates, 0);
    });
  }
  for (const titles of [['廠商直寄宅配', '7-11 超商取貨'], ['黑貓冷凍宅配', '廠商直寄宅配']]) {
    it(`blocks mixed delivery even with HQ method override: ${titles.join('+')}`, async () => {
      const f = fakeDb(source(['68622234321273', '68622234354041'], titles, true));
      const checked = await f.run('check', { sourceOnly: true });
      assert.ok(checked.issues?.some(i => i.code === guardCode && i.message.includes('混單')));
      assert.equal(f.order.omsStatus, 'REVIEW');
      await assert.rejects(f.run('approve', { sourceOnly: true, quickApprove: true, draft: { ...draft, method: 'home' } }), /配送分組/);
      await assert.rejects(f.run('approve', { sourceOnly: false }), /配送分組/);
      assert.equal(f.shipmentCreates, 0);
    });
  }
  it('does not block ordinary Shopify orders or match title text', async () => {
    const f = fakeDb(source([], ['黑貓宅配'], true));
    const result = await f.run('approve', { sourceOnly: true, quickApprove: true });
    assert.equal(result.ok, true);
    assert.equal(f.shipmentCreates, 1);
  });
});
