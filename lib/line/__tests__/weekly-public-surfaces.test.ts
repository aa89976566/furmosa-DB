import assert from 'node:assert/strict';
import { it } from 'node:test';
import { publishWeeklySurfaces } from '../weekly-public-surfaces';

function validFeed() {
  return {
    version: 2,
    revision: 'weekly-2026-w51-r1',
    currency: 'TWD',
    startsAt: 1_797_822_000_000,
    endsAt: 1_798_426_800_000,
    products: [{
      productId: 'product-1',
      variantId: 'variant-1',
      title: '合成商品',
      variantTitle: '50g',
      imageUrl: 'https://cdn.shopify.com/s/files/1/test.jpg',
      priceMinor: 16_500,
      saleMinor: 14_900,
    }],
  };
}

it('loads once and gives both surfaces the same detached frozen public snapshot', async () => {
  const source = validFeed() as ReturnType<typeof validFeed> & {
    cost?: number;
    products: Array<ReturnType<typeof validFeed>['products'][number] & {
      cost?: number;
      version?: string;
    }>;
  };
  source.cost = 6_500;
  source.products[0].cost = 6_500;
  source.products[0].version = 'internal-version';
  let calls = 0;

  const result = await publishWeeklySurfaces(() => {
    calls += 1;
    return source;
  });

  assert.equal(calls, 1);
  assert.ok(result);
  assert.strictEqual(result.homepage, result.weeklyPage);
  assert.deepEqual(result.homepage, validFeed());
  assert.deepEqual(Object.keys(result.homepage),
    ['version', 'revision', 'currency', 'startsAt', 'endsAt', 'products']);
  assert.deepEqual(Object.keys(result.homepage.products[0]), [
    'productId', 'variantId', 'title', 'variantTitle', 'imageUrl', 'priceMinor', 'saleMinor',
  ]);
  assert.ok(Object.isFrozen(result.homepage));
  assert.ok(Object.isFrozen(result.homepage.products));
  assert.ok(Object.isFrozen(result.homepage.products[0]));

  source.revision = 'tampered';
  source.products[0].title = '竄改來源';
  assert.equal(result.homepage.revision, 'weekly-2026-w51-r1');
  assert.equal(result.homepage.products[0].title, '合成商品');
});

it('fails closed without fallback for null, sync errors, rejected loads and throwing getters', async () => {
  assert.equal(await publishWeeklySurfaces(() => null), null);
  assert.equal(await publishWeeklySurfaces(() => { throw new Error('sync'); }), null);
  assert.equal(await publishWeeklySurfaces(async () => { throw new Error('async'); }), null);
  const throwing = Object.defineProperty({}, 'version', {
    get() { throw new Error('getter'); },
  });
  assert.equal(await publishWeeklySurfaces(() => throwing), null);
  const badThen = Object.defineProperty({}, 'then', {
    get() { throw new Error('then getter'); },
  });
  assert.equal(await publishWeeklySurfaces(() => badThen), null);
});

it('fails closed for missing fields, empty products and unsafe public values', async () => {
  const cases: unknown[] = [
    {},
    { ...validFeed(), products: [] },
    { ...validFeed(), version: 3 },
    { ...validFeed(), currency: 'USD' },
    { ...validFeed(), startsAt: '2026-12-21T01:00:00+08:00' },
    { ...validFeed(), endsAt: Number.MAX_SAFE_INTEGER + 1 },
    { ...validFeed(), products: [{ ...validFeed().products[0], priceMinor: -1 }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], priceMinor: -0 }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], priceMinor: 1.5 }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], priceMinor: Number.NaN }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], priceMinor: Number.POSITIVE_INFINITY }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], saleMinor: 20_000 }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], imageUrl: { url: 'x', cost: 1 } }] },
    { ...validFeed(), products: [{ ...validFeed().products[0], imageUrl: 'javascript:alert(1)' }] },
  ];
  for (const feed of cases) assert.equal(await publishWeeklySurfaces(() => feed), null);
});

it('reads accessor-backed fields once so validation and publication cannot observe different values', async () => {
  let reads = 0;
  const item = { ...validFeed().products[0] } as Record<string, unknown>;
  Object.defineProperty(item, 'productId', {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 'product-1' : '';
    },
  });
  const result = await publishWeeklySurfaces(() => ({ ...validFeed(), products: [item] }));
  assert.ok(result);
  assert.equal(reads, 1);
  assert.equal(result.homepage.products[0].productId, 'product-1');
});

it('accepts at most four complete products and rejects a fifth', async () => {
  const products = Array.from({ length: 5 }, (_, index) => ({
    ...validFeed().products[0], productId: `product-${index}`, variantId: `variant-${index}`,
  }));
  assert.ok(await publishWeeklySurfaces(() => ({ ...validFeed(), products: products.slice(0, 4) })));
  assert.equal(await publishWeeklySurfaces(() => ({ ...validFeed(), products })), null);
});

it('does not partially publish when any product is malformed', async () => {
  const feed = validFeed();
  feed.products.push({ ...feed.products[0], variantId: '', title: '壞資料' });
  assert.equal(await publishWeeklySurfaces(() => feed), null);
});
