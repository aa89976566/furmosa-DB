import assert from 'node:assert/strict';
import { it } from 'node:test';
import { auditWeeklyCampaign, weeklyPublicFeed,
  type WeeklyApproval, type WeeklyDiscount, type WeeklyPhoto } from '../weekly-public';
import type { WeeklySources } from '../weekly-sources';

const startsAt = Date.UTC(2026, 11, 14, 1);
const week = 604800000;
const endsAt = startsAt + week;
const base = {
  legacyResourceId: '51', title: '1 包', price: '125.00', availableForSale: true, inventoryQuantity: 3,
  product: { legacyResourceId: '5', title: '模擬商品', vendor: 'mock', productType: 'care',
    status: 'ACTIVE', onlineStoreUrl: 'https://furmosa.com/products/test' },
  barcodes: { nodes: [] },
  inventoryItem: { tracked: true, unitCost: { amount: '50', currencyCode: 'TWD' } },
};
const pack = { unit: '件', unitQty: 1, weightGrams: null, cost: 50, variantId: '51' };
const source: WeeklySources = {
  currency: 'TWD', variants: [base],
  tiers: [{ ...pack, status: 'active', productStatus: 'active', price: 125, policy: 'variant', pooled: false }],
  terms: [{ ...pack, reference: 'internal-only', productId: '5', productTitle: base.product.title,
    variantTitle: base.title, currency: 'TWD', validFrom: startsAt, validUntil: endsAt,
    floorRequired: false, floor: null, barcode: null, stockVerified: true, packCostVerified: true,
    discountApproved: true, poolVerified: false, expenses: null }],
  campaigns: { startsAt, checked: true, fivePackProducts: ['7'], excludedProducts: [], excludedVariants: [] },
  sales: [], salesComplete: true, previous: { startsAt: startsAt - week, productIds: [] },
};
const plan = auditWeeklyCampaign(source, ['8'], startsAt, startsAt)!;
const approval: WeeklyApproval = { status: 'approved', revision: plan.revision, startsAt, endsAt, discountId: 'test' };
const price = { productId: '5', variantId: '51', price: 12500, sale: 11250 };
const discount: WeeklyDiscount = { id: 'test', startsAt, endsAt, currency: 'TWD', status: 'active', prices: [price] };
const photo = { productId: '5', variantId: '51', imageUrl: 'https://cdn.shopify.com/s/files/1/a.jpg?v=42&private=hidden' };
function feed(changes: { data?: WeeklySources; approval?: WeeklyApproval; discount?: WeeklyDiscount;
  photos?: WeeklyPhoto[]; now?: number } = {}) {
  return weeklyPublicFeed(changes.data ?? source, ['8'], changes.approval ?? approval,
    changes.discount ?? discount, changes.photos ?? [photo], changes.now ?? startsAt);
}

it('returns only public fields with integer hundredths and the original photo', () => {
  assert.deepEqual(feed(), {
    version: 2, revision: plan.revision, currency: 'TWD', startsAt, endsAt,
    products: [{ productId:'5', variantId:'51', title:'模擬商品', variantTitle:'1 包',
      imageUrl:'https://cdn.shopify.com/s/files/1/a.jpg?v=42', priceMinor:12500, saleMinor:11250 }],
  });
});
it('excludes the union of five-pack rule and collection, and fails closed on unknown scope', () => {
  assert.equal(auditWeeklyCampaign(source, null, startsAt, startsAt), null);
  assert.deepEqual(auditWeeklyCampaign(source, ['5'], startsAt, startsAt)?.picks, []);
  const data = { ...source, campaigns: { ...source.campaigns!, fivePackProducts:['5'] } };
  assert.deepEqual(auditWeeklyCampaign(data, [], startsAt, startsAt)?.picks, []);
  assert.equal(weeklyPublicFeed(source, ['5'], approval, discount, [photo], startsAt), null);
  assert.deepEqual(source.campaigns?.fivePackProducts, ['7']);
});
it('rejects missing approval, revoked approval, mismatched versions and stale cards', () => {
  assert.equal(weeklyPublicFeed(source, [], null, discount, [photo], startsAt), null);
  assert.equal(feed({approval:{...approval,status:'revoked'}}), null);
  assert.equal(feed({approval:{...approval,revision:'old'}}), null);
  assert.equal(feed({approval:{...approval,endsAt:endsAt+1}}), null);
  assert.equal(feed({now:startsAt-1}), null);
  assert.ok(feed({now:endsAt-1}));
  assert.equal(feed({now:endsAt}), null);
});
it('requires a current, independent discount matching both IDs, price and sale exactly', () => {
  assert.equal(weeklyPublicFeed(source, [], approval, null, [photo], startsAt), null);
  for (const patch of [{id:'wrong'}, {currency:'USD'}, {startsAt:startsAt+1}, {endsAt:endsAt-1},
    {prices:[]}, {prices:[price,price]}, ...[{productId:'3'}, {variantId:'50'}, {sale:11251}, {price:12400}]
      .map(x=>({prices:[{...price,...x}]}))]) {
    assert.equal(feed({discount:{...discount,...patch}}), null);
  }
  assert.equal(feed({discount:{...discount,status:'inactive'}}), null);
});
it('never fills a missing, duplicated, mismatched or unsafe photo with unrelated media', () => {
  for (const photos of [[],[photo,photo],[{...photo,productId:'4'}],[{...photo,variantId:'52'}],
    ...['http://furmosa.com/cdn/shop/a.png','https://cdn.shopify.com.example.org/s/files/a.jpg',
      'https://furmosa.com/other/a.jpg','https://example.com/a.png'].map(imageUrl=>[{...photo,imageUrl}])]) {
    assert.equal(feed({photos}), null);
  }
});
it('drops the version if stock, pack cost, terms or history are no longer verified', () => {
  for (const patch of [{variants:[{...base,inventoryQuantity:0}]}, {terms:[]}, {previous:null},
    {tiers:[{...source.tiers[0],cost:51}]}, {campaigns:null}]) {
    assert.equal(feed({data:{...source,...patch}}), null);
  }
});
