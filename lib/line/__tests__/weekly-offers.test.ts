import assert from 'node:assert/strict';
import { it } from 'node:test';
import { weeklyProducts } from '../shop-catalog';
import { buildShopProductMessages, buildShopFallbackMessages } from '../shop-flex';

const product = { id: '12', title: '凍乾', handle: 'treat', image: { src: 'https://furmosa.com/a.jpg' },
  variants: [{ id: '98', title: '30g', price: 165, available: true }] };
const feed = { version: 1, currency: 'TWD', label: '任選 5 包 9 折', ends: '', rate: 10, products: [product] };

it('shows each Shopify product once, preserving its actual LINE price', () => {
  const items = weeklyProducts({ ...feed, products: [product, { ...product, variants: [{ ...product.variants[0], id: '99' }] },
    { ...product, id: '13', variants: [{ ...product.variants[0], available: false }] }] });
  assert.equal(items.length, 1);
  assert.equal(items[0].price, 165);
  assert.match(items[0].description!, /任選 5 包 9 折.*149/);
  assert.deepEqual(weeklyProducts({ ...feed, ends: '2026-01-01T00:00:00Z' }, Date.UTC(2026,0,1)), []);
  assert.throws(() => weeklyProducts({ ...feed, currency: 'USD' }));
});

it('links to the correct offer and hides unsupported cart actions', () => {
  const [item] = weeklyProducts(feed);
  const card = (websiteOnly: boolean) => JSON.stringify(buildShopProductMessages('weekly', [{ ...item, websiteOnly }]));
  assert.match(card(false), /原價加入 LINE 購物車/);
  assert.match(card(true), /weekly-deals#deal-12/);
  assert.doesNotMatch(card(true), /jd=shop_add/);
  assert.match(JSON.stringify(buildShopFallbackMessages('weekly')), /weekly-deals/);
});
