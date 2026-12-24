import assert from 'node:assert/strict';
import test from 'node:test';
import { findLineShopProduct, getCollectionUrl, listLineShopListing, weeklyProducts } from '../shop-catalog';
import { buildLineShopCartMessages, computeLineShopCartSummary, priceLineShopOrderItems, revalidateLineShopDraft } from '../shop-checkout';
import { buildShopProductMessages } from '../shop-flex';

test('budget cards follow the Shopify collection and link only the cheapest available eligible SKU', async t => {
  const product = (id: number, price: number, day: string) => ({
    id, title: '小包' + id, handle: 'item-' + id, published_at: '2026-12-' + day + 'T09:00:00Z',
    images: [{ src: 'https://furmosa.com/a.jpg' }], variants: [{ id, price, available: true }],
  });
  const mixed = { ...product(3, 150, '12'), variants: [
    { id: 30, price: 150, available: true }, { id: 31, price: 40, available: false },
    { id: 32, price: 99, available: true }, { id: 33, price: 75, available: true, title: '單支' },
  ] };
  let price = 100;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.match(url, /\/collections\/under-100\/products\.json/);
    assert.equal(init.cache, 'no-store');
    return Response.json({ products: [product(1, price, '11'), product(2, 101, '14'), mixed,
      product(4, 0, '15'), { ...product(5, 50, '15'), handle: 'hotac-2027-card' }, mixed] });
  });
  const items = await listLineShopListing('budget');
  assert.deepEqual(items.map(p => p.variantId), ['33', '1', '5']);
  assert.deepEqual(items[0].variants?.map(v => v.price), [75, 99]);
  assert.match(items[0].description!, /單支/);
  assert.match(getCollectionUrl('budget'), /\/collections\/under-100$/);
  const card = JSON.stringify(buildShopProductMessages('budget', [{ ...items[0], websiteOnly: true }]));
  assert.match(card, /\/products\/item-3\?variant=33/);
  assert.doesNotMatch(card, /weekly-deals|jd=shop_add/);
  price = 120;
  assert.deepEqual((await listLineShopListing('budget')).map(p => p.variantId), ['33', '5']);
});

test('fixed-price weekly items do not count toward five packs or receive another discount', () => {
  const feed = { version: 1, currency: 'TWD', label: '本週優惠', pricing: 'fixed', rate: 0,
    ends: '2026-12-21T09:00:00+08:00', products: [{ id: '18', title: '拼圖喵 180g', handle: 'puzzle',
      image: { src: 'https://furmosa.com/p.jpg' },
      variants: [{ id: '95', title: '隨機出貨，恕不挑味', price: 95, available: true }] }] };
  const [offer] = weeklyProducts(feed, Date.parse('2026-12-16T00:00:00Z'));
  assert.equal(offer.fixedWeekly, true);
  assert.match(offer.description!, /隨機出貨，恕不挑味.*不併九折/);
  const fixed = { productId: offer.id, title: offer.title, variantId: offer.variantId, variantTitle: offer.variantTitle,
    quantity: 5, price: offer.price, fixedWeekly: offer.fixedWeekly, category: 'weekly' as const };
  const pack = { ...fixed, variantId: '51', fixedWeekly: false, category: 'five_pack' as const, price: 100 };
  assert.equal(computeLineShopCartSummary([fixed]).subtotal, 475);
  assert.equal(computeLineShopCartSummary([fixed, { ...pack, quantity: 4 }]).eligibleQuantity, 4);
  assert.equal(computeLineShopCartSummary([fixed, { ...pack, quantity: 4 }]).discount, 0);
  const mixed = buildLineShopCartMessages({ items: [fixed, { ...pack, quantity: 4 }] });
  assert.match(JSON.stringify(mixed), /再選 1 包九折專區商品/);
  assert.equal(computeLineShopCartSummary([fixed, pack]).subtotal, 925);
  assert.deepEqual(priceLineShopOrderItems([fixed, pack]).map(row => row.unitPrice), [95, 90]);
  const stock = { ...offer, variants: [{ ...offer.variants![0], price: 99 }] };
  const draft = { items: [fixed] };
  assert.equal(revalidateLineShopDraft(draft, [stock], [offer]).status, 'valid');
  assert.equal(revalidateLineShopDraft(draft, [stock], [{ ...offer, variantId: '96' }]).status, 'unavailable');
  assert.equal(revalidateLineShopDraft(draft, [], [offer]).status, 'unavailable');
  const expired = weeklyProducts(feed, Date.parse(feed.ends));
  assert.equal(revalidateLineShopDraft(draft, [stock], expired).status, 'unavailable');
});

test('unreceived random pack stays visible but cannot be added via an old LINE button', async t => {
  const fixedOffers = [false, true].map((available, index) => ({
    id: String(200 + index), title: '商品' + index, handle: 'weekly-' + index,
    image: { src: 'https://furmosa.com/test.jpg' },
    variants: [{ id: String(120 + index), title: index ? '30g' : '六種口味隨機出貨，恕不挑味', price: 95, available }],
  }));
  const feed = { version: 1, currency: 'TWD', label: '本週優惠', rate: 0, pricing: 'fixed',
    ends: new Date(Date.now() + 3600000).toISOString(), products: [], fixedOffers };
  t.mock.method(globalThis, 'fetch', async () => Response.json(feed));
  const items = await listLineShopListing('weekly');
  assert.equal(items.length, 2);
  assert.match(JSON.stringify(buildShopProductMessages('weekly', items.slice(0, 1))), /查看到貨狀態/);
  assert.doesNotMatch(JSON.stringify(buildShopProductMessages('weekly', items.slice(0, 1))), /jd=shop_add|到官網購買/);
  assert.equal(await findLineShopProduct('120', 'weekly'), undefined);
  assert.equal((await findLineShopProduct('121', 'weekly'))?.fixedWeekly, true);
});
