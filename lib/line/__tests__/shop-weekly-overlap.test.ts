import assert from 'node:assert/strict';
import test from 'node:test';
import { weeklyProducts, applyLambwolfWeeklyOffers } from '../shop-catalog';

const endShort = '2027-01-08T16:00:00Z'; // 1/9 00:00 Taiwan, last included minute 1/8 23:59
const endLong = '2027-01-11T16:00:00Z';
const offer = (id: string, variant: string, price: number, end?: string, available = true, preorder = false) => ({
  id, title: '玩具 ' + id, handle: 'toy-' + id,
  image: { src: 'https://furmosa.com/test.jpg' },
  variants: [{ id: variant, title: 'Default Title', price, available }],
  ...(end === undefined ? {} : { offer_ends_at: end }), offer_preorder: preorder,
});
const feed = (fixedOffers: ReturnType<typeof offer>[]) => ({
  version: 1, currency: 'TWD', label: '本週優惠', rate: 0, pricing: 'fixed', ends: endLong, products: [], fixedOffers,
});
const short = offer('11', '101', 439, endShort, true, true);
const long = offer('12', '102', 65, endLong);

test('overlapping offers have individual deadlines and prices', () => {
  const items = weeklyProducts(feed([short, long]), Date.parse('2027-01-08T15:59:59Z'));
  assert.deepEqual(items.map(p => [p.variantId, p.price]), [['101', 439], ['102', 65]]);
  assert.match(items[0].description!, /預購.*不併九折/);
  assert.notEqual(items[0].description, items[1].description);
  assert.ok(items.every(p => p.fixedWeekly));
});
test('short expiry does not hide the long campaign; exact boundary is exclusive', () => {
  assert.deepEqual(weeklyProducts(feed([short, long]), Date.parse(endShort)).map(p => p.variantId), ['102']);
  assert.deepEqual(weeklyProducts(feed([short, long]), Date.parse(endLong)), []);
});
test('invalid or out-of-envelope deadlines fail closed without hiding other offers', () => {
  const bad = [offer('13', '103', 619, 'tomorrow'), offer('14', '104', 749, '2027-01-12T00:00:00Z'),
    offer('15', '105', 439, '2027-01-08T23:59:00')];
  assert.deepEqual(weeklyProducts(feed([...bad, long]), Date.parse('2027-01-02T00:00:00Z')).map(p => p.variantId), ['102']);
});
test('legacy single-deadline feeds still work, and unavailable offers cannot be bought', () => {
  const offers = [offer('16', '106', 95), offer('17', '107', 95, endShort, false)];
  const items = weeklyProducts(feed(offers), Date.parse('2027-01-02T00:00:00Z'));
  assert.equal(items.length, 2);
  assert.equal(items[0].fixedWeekly, true);
  assert.equal(items[1].websiteOnly, true);
  assert.equal(items[1].available, false);
});

test('general catalog uses exact active Lambwolf offer and restores base after expiry', () => {
  const [base] = weeklyProducts(feed([offer('11', '101', 490, endLong)]), Date.parse('2027-01-02T00:00:00Z'));
  const regular = { ...base, fixedWeekly: false, tags: ['lambwolf-quote-20270102'] };
  const promo = weeklyProducts(feed([short]), Date.parse('2027-01-02T00:00:00Z'));
  const [discounted] = applyLambwolfWeeklyOffers([regular], promo);
  assert.equal(discounted.price, 439);
  assert.equal(discounted.variants?.[0].price, 439);
  assert.equal(discounted.fixedWeekly, true);
  assert.equal(applyLambwolfWeeklyOffers([regular], weeklyProducts(feed([short]), Date.parse(endShort)))[0].price, 490);
});
test('cross-variant, non-preorder, stale higher price or unrelated tag cannot promote a regular SKU', () => {
  const [base] = weeklyProducts(feed([offer('11', '101', 490, endLong)]), Date.parse('2027-01-02T00:00:00Z'));
  const regular = { ...base, fixedWeekly: false, tags: ['lambwolf-quote-20270102'] };
  const [promo] = weeklyProducts(feed([short]), Date.parse('2027-01-02T00:00:00Z'));
  assert.equal(applyLambwolfWeeklyOffers([regular], [{ ...promo, variantId: 'other' }])[0].price, 490);
  assert.equal(applyLambwolfWeeklyOffers([regular], [{ ...promo, preorderWeekly: false }])[0].price, 490);
  assert.equal(applyLambwolfWeeklyOffers([regular], [{ ...promo, price: 600 }])[0].price, 490);
  assert.equal(applyLambwolfWeeklyOffers([{ ...regular, tags: [] }], [promo])[0].price, 490);
});
