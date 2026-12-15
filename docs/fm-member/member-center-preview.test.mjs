import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import * as memberCenter from './member-center-preview.mjs';

const { prepareMemberPurchases } = memberCenter;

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

function profileFixture() {
  let time = now, petRevision = 'pets-1', activityRevision = 'activities-1';
  const intent = { verified: true, channel: 'line', route: 'member', shop: 'furmosa',
    member: 'member-a', subject: 'U-a', generation: 'g-1', session: 's-1',
    issuedAt: now - 1_000, expiresAt: now + 60_000 };
  const live = { ...intent };
  let petReads = 0, activityReads = 0;
  const pets = [
    { petKey: hash('pet-a'), name: '阿福', species: 'dog',
      imageUrl: 'https://cdn.example.test/a.jpg', medicalNote: 'must-not-leak' },
    { petKey: hash('pet-b'), name: '阿福', species: 'cat', imageUrl: null },
  ];
  const activities = [
    { activityKey: hash('activity-a'), title: '新手爸媽見面會',
      startsAt: now + 86_400_000, status: 'registered', contactPhone: 'must-not-leak' },
  ];
  const source = {
    intent,
    now: () => time,
    current: () => ({ ...live }),
    petRevision: () => petRevision,
    activityRevision: () => activityRevision,
    readPets: async owner => {
      petReads++;
      assert.deepEqual(owner, { shop: 'furmosa', member: 'member-a' });
      return { complete: true, errorFree: true, verified: true, shop: owner.shop,
        member: owner.member, revision: petRevision, rows: structuredClone(pets) };
    },
    readActivities: async owner => {
      activityReads++;
      assert.deepEqual(owner, { shop: 'furmosa', member: 'member-a' });
      return { complete: true, errorFree: true, verified: true, shop: owner.shop,
        member: owner.member, revision: activityRevision, rows: structuredClone(activities) };
    },
  };
  return { source, intent, live, pets, activities,
    setTime: value => { time = value; },
    setPetRevision: value => { petRevision = value; },
    setActivityRevision: value => { activityRevision = value; },
    counts: () => ({ petReads, activityReads }) };
}

test('verified member sees own pets and activities without private identities', async () => {
  assert.equal(typeof memberCenter.prepareMemberProfile, 'function');
  const f = profileFixture();
  const show = await memberCenter.prepareMemberProfile(f.source);
  const result = show();
  assert.deepEqual(result.pets, [
    { name: '阿福', species: 'dog', imageUrl: 'https://cdn.example.test/a.jpg' },
    { name: '阿福', species: 'cat', imageUrl: null },
  ]);
  assert.deepEqual(result.activities, [
    { title: '新手爸媽見面會', startsAt: now + 86_400_000, status: 'registered' },
  ]);
  const json = JSON.stringify(result);
  for (const secret of ['member-a', 'U-a', hash('pet-a'), hash('activity-a'),
    'medicalNote', 'contactPhone', 'must-not-leak']) assert.ok(!json.includes(secret));
});

test('unverified, expired and wrong-route sessions never read pets or activities', async () => {
  for (const change of [
    x => { x.verified = false; }, x => { x.expiresAt = now; }, x => { x.route = 'shop'; },
  ]) {
    const f = profileFixture(); change(f.live);
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
    assert.deepEqual(f.counts(), { petReads: 0, activityReads: 0 });
  }
});

test('verified complete zero results remain distinguishable from unavailable data', async () => {
  const f = profileFixture();
  f.pets.splice(0); f.activities.splice(0);
  assert.deepEqual((await memberCenter.prepareMemberProfile(f.source))(),
    { pets: [], activities: [] });
});

test('incomplete, unverified or wrongly scoped profile batches fail closed', async () => {
  for (const changed of [
    { complete: false }, { errorFree: false }, { verified: false },
    { member: 'member-other' }, { revision: 'stale' }, { rows: null },
  ]) {
    const f = profileFixture(), read = f.source.readPets;
    f.source.readPets = async owner => ({ ...(await read(owner)), ...changed });
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
  }
});

test('duplicate or malformed pet and activity rows fail closed', async () => {
  {
    const f = profileFixture();
    f.pets.push({ ...f.pets[0] });
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
  }
  {
    const f = profileFixture();
    f.activities.push({ ...f.activities[0] });
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
  }
  for (const change of [
    pet => { pet.species = 'rabbit'; },
    pet => { pet.imageUrl = 'http://insecure.example.test/pet.jpg'; },
    pet => { pet.name = ' 阿福'; },
  ]) {
    const f = profileFixture(); change(f.pets[0]);
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
  }
});

test('rebind or revision changes while profile data loads discard the whole result', async () => {
  {
    const f = profileFixture(), read = f.source.readPets;
    f.source.readPets = async owner => {
      const batch = await read(owner); f.live.subject = 'U-other'; return batch;
    };
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
    assert.equal(f.counts().activityReads, 0);
  }
  {
    const f = profileFixture(), read = f.source.readActivities;
    f.source.readActivities = async owner => {
      const batch = await read(owner); f.setActivityRevision('activities-2'); return batch;
    };
    assert.equal((await memberCenter.prepareMemberProfile(f.source))(), null);
  }
});

test('prepared profile invalidates permanently after rebind, revision change or time rollback', async () => {
  for (const invalidate of [
    f => { f.live.generation = 'g-2'; },
    f => { f.setPetRevision('pets-2'); },
    f => { f.setActivityRevision('activities-2'); },
    f => { f.setTime(now - 1); },
  ]) {
    const f = profileFixture(), show = await memberCenter.prepareMemberProfile(f.source);
    assert.ok(show()); invalidate(f);
    assert.equal(show(), null);
    assert.equal(show(), null);
  }
});

