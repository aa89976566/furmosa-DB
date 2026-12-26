import assert from 'node:assert/strict';
import test from 'node:test';
import { currentShopHomeMessages, refreshedShopMessages } from '../shop-checkout';
import { findLineShopProduct, listLineShopListing, normalizeShopifyProducts } from '../shop-catalog';

const product = (id: number, price = 100, available = true) => ({
  id, title: '凍乾' + id, handle: 'item-' + id,
  image: { src: 'https://furmosa.com/' + price + '.jpg' },
  variants: [{ id, price, available }],
});
const items = normalizeShopifyProducts({ products: [product(123)] });
const full = Array.from({ length: 100 }, (_, i) => product(i + 1));

test('all and named collections include later pages without duplicate or sold out items', async t => {
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.cache, 'no-store');
    return Response.json({ products: url.endsWith('page=1') ? full : [product(100), product(101), product(102, 90, false)] });
  });
  assert.equal((await listLineShopListing('all')).length, 101);
  assert.equal((await findLineShopProduct('101', 'snacks', true))?.id, '101');
  assert.equal(await findLineShopProduct('102'), undefined);
});

test('listing refreshes price, image and removal on the next tap', async t => {
  let price = 100;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ products: price ? [product(1, price)] : [] }));
  assert.equal((await listLineShopListing('all'))[0].price, 100);
  price = 85;
  const [next] = await listLineShopListing('all');
  assert.equal(next.price, 85);
  assert.match(next.imageUrl!, /85.jpg/);
  price = 0;
  assert.equal(await findLineShopProduct('1'), undefined);
});

test('partial or repeating Shopify responses cannot validate checkout', async t => {
  let repeat = false;
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    repeat || url.endsWith('page=1') ? Response.json({ products: full }) : new Response('', { status: 503 }));
  await assert.rejects(listLineShopListing('all'), /503/);
  repeat = true;
  await assert.rejects(listLineShopListing('all'), /分頁重複/);
});

test('group buy menu remains available regardless of checkout-ready offers', async () => {
  assert.match(JSON.stringify(await currentShopHomeMessages(async () => items)), /團購專區/);
  assert.match(JSON.stringify(await currentShopHomeMessages(async () => [])), /團購專區/);
});

test('stale cards return fresh weekly offers or regular products without a second tap', async () => {
  const weekly = await refreshedShopMessages(async category => category === 'weekly' ? items : []);
  assert.equal(weekly[0].type, 'text');
  assert.match(JSON.stringify(weekly[1]), /凍乾123/);
  const regular = await refreshedShopMessages(async category => {
    if (category === 'weekly') throw new Error('offline');
    return items;
  });
  assert.match(JSON.stringify(regular[1]), /凍乾123/);
});
