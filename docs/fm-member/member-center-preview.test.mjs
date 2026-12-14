import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { prepareMemberPurchases } from './member-center-preview.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const now = 1_800_000_000_000;

function order(overrides = {}) {
  return {
    orderKey: hash('order-a'), channel: 'shopify', placedAt: now - 5_000,
    orderState: 'open', paymentState: 'paid', currency: 'TWD',
    goodsMinor: 10_000, shippingMinor: 600, discountMinor: 600, totalMinor: 10_000,
    capturedMinor: 10_000, refundedMinor: 0, paidMinor: 10_000,
    customerPhone: 'must-not-leak', unitCostMinor: 1,
    items: [{ lineKey: hash('line-a'), title: '豪大大雞霸', variant: '50g', quantity: 1,
      imageUrl: 'https://cdn.example.test/chicken.jpg', historicalUnitMinor: 10_000,
      offerKey: hash('offer-a'), sku: 'private-sku' }],
    ...overrides,
  };
}

function fixture(rows = [order()]) {
  let time = now, revision = 'orders-1';
  const quoteVersions = new Map([[hash('offer-a'), 'quote-1']]);
  const intent = { verified: true, channel: 'line', route: 'member', shop: 'furmosa',
    member: 'member-a', subject: 'U-a', generation: 'g-1', session: 's-1',
    issuedAt: now - 1_000, expiresAt: now + 60_000 };
  const live = { ...intent };
  let reads = 0, quotes = 0;
  const source = {
    intent,
    now: () => time,
    current: () => ({ ...live }),
    orderRevision: () => revision,
    readOrders: async owner => {
      reads++;
      assert.deepEqual(owner, { shop: 'furmosa', member: 'member-a' });
      return { complete: true, errorFree: true, shop: owner.shop, member: owner.member,
        revision, rows: structuredClone(rows), rawCustomer: 'private' };
    },
    quote: async (owner, offer) => {
      quotes++;
      assert.deepEqual(owner, { shop: 'furmosa', member: 'member-a' });
      return { verified: true, currency: 'TWD', currentPriceMinor: 10_000, stock: 7,
        sellable: true, revision: quoteVersions.get(offer), token: hash('token-' + offer),
        unitCostMinor: 1 };
    },
    quoteRevision: offer => quoteVersions.get(offer),
  };
  return { source, live, intent, quoteVersions,
    setTime: value => { time = value; }, setRevision: value => { revision = value; },
    counts: () => ({ reads, quotes }) };
}

test('verified member sees recent purchases, all orders and a fresh reorder offer', async () => {
  const f = fixture(), show = await prepareMemberPurchases(f.source), result = show();
  assert.equal(result.recentPurchases[0].title, '豪大大雞霸');
  assert.equal(result.recentPurchases[0].reorder.currentPriceMinor, 10_000);
  assert.equal(result.recentPurchases[0].reorder.requiresConfirmation, false);
  assert.equal(result.allOrders.length, 1);
});

test('unverified, expired and wrong-route sessions never start an order read', async () => {
  for (const change of [
    x => { x.verified = false; }, x => { x.expiresAt = now; }, x => { x.route = 'shop'; },
    x => { x.subject = ' U-a'; },
  ]) {
    const f = fixture(); change(f.live);
    assert.equal((await prepareMemberPurchases(f.source))(), null);
    assert.deepEqual(f.counts(), { reads: 0, quotes: 0 });
  }
});

test('a rebind while orders load discards the whole result', async () => {
  const f = fixture(), read = f.source.readOrders;
  f.source.readOrders = async owner => { const result = await read(owner); f.live.subject = 'U-other'; return result; };
  assert.equal((await prepareMemberPurchases(f.source))(), null);
});

test('an order revision change while loading discards the whole result', async () => {
  const f = fixture(), read = f.source.readOrders;
  f.source.readOrders = async owner => { const result = await read(owner); f.setRevision('orders-2'); return result; };
  assert.equal((await prepareMemberPurchases(f.source))(), null);
});

test('a rebind after rendering invalidates the previously prepared screen', async () => {
  const f = fixture(), show = await prepareMemberPurchases(f.source);
  assert.ok(show()); f.live.generation = 'g-2';
  assert.equal(show(), null); assert.equal(show(), null);
});

test('incomplete or wrongly scoped batches fail closed', async () => {
  for (const changed of [{ complete: false }, { errorFree: false }, { member: 'other' }, { revision: 'old' }]) {
    const f = fixture(), read = f.source.readOrders;
    f.source.readOrders = async owner => ({ ...(await read(owner)), ...changed });
    assert.equal((await prepareMemberPurchases(f.source))(), null);
  }
});

test('invalid money arithmetic and non-TWD data fail closed', async () => {
  for (const row of [order({ totalMinor: 9_999 }), order({ refundedMinor: 1, paidMinor: 10_000 }),
    order({ currency: 'USD' }), order({ capturedMinor: 10_001, paidMinor: 10_001 })]) {
    assert.equal((await prepareMemberPurchases(fixture([row]).source))(), null);
  }
});

test('duplicate order and line identities fail closed instead of merging', async () => {
  const a = order(), b = order({ placedAt: now - 2_000 });
  assert.equal((await prepareMemberPurchases(fixture([a, b]).source))(), null);
  b.orderKey = hash('order-b');
  assert.equal((await prepareMemberPurchases(fixture([a, b]).source))(), null);
});

test('same textual business number from two channels stays as two trusted rows', async () => {
  const a = order(), b = order({ orderKey: hash('line:100'), channel: 'line', placedAt: now - 2_000,
    items: [{ ...order().items[0], lineKey: hash('line-b') }], displayNumber: '100' });
  a.displayNumber = '100';
  const result = (await prepareMemberPurchases(fixture([a, b]).source))();
  assert.equal(result.allOrders.length, 2);
});

test('pending and fully refunded orders remain in history but not recent purchases', async () => {
  const pending = order({ orderKey: hash('pending'), paymentState: 'pending', capturedMinor: 0,
    paidMinor: 0, items: [{ ...order().items[0], lineKey: hash('pending-line') }] });
  const refunded = order({ orderKey: hash('refunded'), paymentState: 'refunded', refundedMinor: 10_000,
    paidMinor: 0, items: [{ ...order().items[0], lineKey: hash('refund-line') }] });
  const result = (await prepareMemberPurchases(fixture([pending, refunded]).source))();
  assert.equal(result.recentPurchases.length, 0);
  assert.equal(result.allOrders.length, 2);
});

test('cancelled and partially refunded facts remain distinct in all orders', async () => {
  const row = order({ orderState: 'cancelled', paymentState: 'partially_refunded',
    refundedMinor: 2_000, paidMinor: 8_000 });
  const result = (await prepareMemberPurchases(fixture([row]).source))();
  assert.deepEqual({ state: result.allOrders[0].orderState, payment: result.allOrders[0].paymentState,
    paid: result.allOrders[0].paidMinor }, { state: 'cancelled', payment: 'partially_refunded', paid: 8_000 });
});

test('reorder always uses current stock and price, never the historical price', async () => {
  const f = fixture([order({ items: [{ ...order().items[0], historicalUnitMinor: 8_000 }] })]);
  f.source.quote = async () => ({ verified: true, currency: 'TWD', currentPriceMinor: 11_000,
    stock: 2, sellable: true, revision: 'quote-1', token: hash('fresh-token') });
  const offer = (await prepareMemberPurchases(f.source))().recentPurchases[0].reorder;
  assert.deepEqual(offer, { token: hash('fresh-token'), currentPriceMinor: 11_000,
    availableQuantity: 2, requiresConfirmation: true });
});

test('sold-out, disabled and malformed quotes never produce a reorder action', async () => {
  for (const quote of [
    { verified: true, currency: 'TWD', currentPriceMinor: 10_000, stock: 0, sellable: true, revision: 'quote-1', token: null },
    { verified: true, currency: 'TWD', currentPriceMinor: 10_000, stock: 7, sellable: false, revision: 'quote-1', token: null },
    { verified: false, currency: 'TWD', currentPriceMinor: 1, stock: 7, sellable: true, revision: 'quote-1', token: hash('bad') },
  ]) {
    const f = fixture(); f.source.quote = async () => quote;
    assert.equal((await prepareMemberPurchases(f.source))().recentPurchases[0].reorder, null);
  }
});

test('a quote outage preserves verified history but withholds reorder', async () => {
  const f = fixture(); f.source.quote = async () => { throw Error('private outage'); };
  const result = (await prepareMemberPurchases(f.source))();
  assert.equal(result.allOrders.length, 1);
  assert.equal(result.recentPurchases[0].reorder, null);
});

test('a quote revision change invalidates an old screen', async () => {
  const f = fixture(), show = await prepareMemberPurchases(f.source);
  assert.ok(show()); f.quoteVersions.set(hash('offer-a'), 'quote-2');
  assert.equal(show(), null);
});

test('time rollback and expiry invalidate prepared output', async () => {
  for (const value of [now - 1, now + 60_000]) {
    const f = fixture(), show = await prepareMemberPurchases(f.source);
    f.setTime(value); assert.equal(show(), null);
  }
});

test('public output omits identities, raw keys, contact data, costs and private quote fields', async () => {
  const f = fixture(), json = JSON.stringify((await prepareMemberPurchases(f.source))());
  for (const secret of ['member-a', 'U-a', hash('order-a'), hash('line-a'), hash('offer-a'),
    'must-not-leak', 'private-sku', 'unitCostMinor', 'rawCustomer']) assert.ok(!json.includes(secret));
  assert.ok(json.includes('豪大大雞霸'));
});

test('only five latest net-paid lines receive recent purchase and quote work', async () => {
  const rows = Array.from({ length: 7 }, (_, index) => order({
    orderKey: hash('order-' + index), placedAt: now - index,
    items: [{ ...order().items[0], lineKey: hash('line-' + index), offerKey: hash('offer-' + index) }],
  }));
  const f = fixture(rows);
  for (let index = 0; index < 7; index++) f.quoteVersions.set(hash('offer-' + index), 'quote-' + index);
  f.source.quote = async (_owner, offer) => ({ verified: true, currency: 'TWD', currentPriceMinor: 10_000,
    stock: 1, sellable: true, revision: f.quoteVersions.get(offer), token: hash('token-' + offer) });
  const result = (await prepareMemberPurchases(f.source))();
  assert.equal(result.recentPurchases.length, 5);
  assert.equal(result.allOrders.length, 7);
  assert.equal(f.counts().quotes, 0); // custom quote replaced the counting adapter
});
