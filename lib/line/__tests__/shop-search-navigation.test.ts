import assert from 'node:assert/strict';
import { it } from 'node:test';
import {
  buildLineShopSearchData, normalizeLineShopSearchQuery, parseLineShopSearch,
  parseLineShopSearchRequest, resolveLineShopSearchPostback,
  type LineShopProduct, type LineShopSearchLocation,
} from '../shop-catalog';
import { buildShopProductMessages, buildShopProductDetailMessages, buildShopSearchFailureMessages } from '../shop-flex';

const products: LineShopProduct[] = Array.from({ length: 12 }, (_, i) => ({
  id: String(i), title: (i < 6 ? '雞霸' : '牛肉') + ' ' + i, handle: 'fixture-' + i,
  productType: '零食', tags: [], imageUrl: null, variantId: String(100 + i),
  variantTitle: i % 2 ? '雙片裝50g' : '單片50g', price: 165 + i,
  available: true,
}));
const location: LineShopSearchLocation = { query: '雞霸', page: 2 };
const request = (at = location, variantId?: string) => parseLineShopSearchRequest(buildLineShopSearchData(at, variantId));
const loadProducts = async () => products;
const idle = async () => null;
const snapshot = { flow: 'shop', step: 'CART', recent: true, knownTime: true, knownStep: true };

it('reconstructs page 2 detail and exact back without search state or direct add', async () => {
  const result = await resolveLineShopSearchPostback(request(), idle, loadProducts);
  assert.equal(result.kind, 'list');
  if (result.kind !== 'list') return assert.fail();
  const data = buildLineShopSearchData(result.location, '105');
  const list = JSON.stringify(buildShopProductMessages('all', result.products, { search: result.location.query, page: result.location.page }));
  assert.ok(list.includes(data));
  assert.doesNotMatch(list, /jd=shop_add/);
  const detail = await resolveLineShopSearchPostback(parseLineShopSearchRequest(data), idle, loadProducts);
  if (detail.kind !== 'detail') return assert.fail();
  assert.equal(detail.product.variantId, '105');
  const raw = JSON.stringify(buildShopProductDetailMessages(detail.product, 'all', detail.location));
  assert.ok(raw.includes(buildLineShopSearchData(location)));
  assert.match(raw, /jd=shop_product&variant=105&category=all/);
  assert.match(raw, /雙片裝50g/);
  assert.match(raw, /NT\$170/);
  assert.match(raw, /前往一般商品頁/);
  assert.doesNotMatch(raw, /jd=shop_add/);
  const back = await resolveLineShopSearchPostback(request(detail.location), idle, loadProducts);
  if (back.kind !== 'list') return assert.fail();
  assert.deepEqual(back.location, location);
  assert.match(JSON.stringify(buildShopProductDetailMessages(detail.product)), /jd=shop_add&variant=105&category=all/);
});

it('keeps two independent old query cards after a different query', async () => {
  const other = { query: '牛肉', page: 2 };
  const a = request(location, '105');
  const b = request(other, '111');
  const second = await resolveLineShopSearchPostback(b, idle, loadProducts);
  const first = await resolveLineShopSearchPostback(a, idle, loadProducts);
  if (first.kind !== 'detail' || second.kind !== 'detail') return assert.fail();
  assert.deepEqual(first.location, location);
  assert.deepEqual(second.location, other);
  assert.equal(first.product.variantId, '105');
  assert.equal(second.product.variantId, '111');
});

it('normalizes once and enforces Unicode, length, page, duplicate and variant bounds', () => {
  const query = 'Ａ＆Ｂ＝５０％ 🐶';
  const normalized = 'A&B=50% 🐶';
  assert.equal(normalizeLineShopSearchQuery(query), normalized);
  assert.deepEqual(request({ query, page: 9999 }, '9'.repeat(20)), {
    kind: 'results', location: { query: normalized, page: 9999 }, variantId: '9'.repeat(20),
  });
  assert.deepEqual(request({ query: '%25 & =', page: 1 }), { kind: 'results', location: { query: '%25 & =', page: 1 } });
  assert.ok(normalizeLineShopSearchQuery('牛'.repeat(20)));
  assert.equal(normalizeLineShopSearchQuery('牛'.repeat(21)), null);
  assert.equal(normalizeLineShopSearchQuery('🐶'.repeat(20)), null);
  for (const bad of ['\ud800', '\u0000a', 'a\n', 'a\ufffd']) assert.equal(normalizeLineShopSearchQuery(bad), null);
  assert.equal(parseLineShopSearch('找　Ａ＆Ｂ'), 'A&B');
  const worst = '🐶'.repeat(19) + 'a'.repeat(1);
  assert.ok(buildLineShopSearchData({ query: worst, page: 9999 }, '9'.repeat(20)).length <= 300);
  for (const page of ['-1', '2.5', 'NaN', '1e2', '0']) {
    assert.deepEqual(parseLineShopSearchRequest('jd=shop_search&query=abc&page=' + page), {
      kind: 'results', location: { query: 'abc', page: 1 },
    });
  }
  assert.deepEqual(parseLineShopSearchRequest('jd=shop_search&query=abc&page=99999'), { kind: 'results', location: { query: 'abc', page: 9999 } });
  const base = 'jd=shop_search&query=abc&extra=';
  assert.equal(parseLineShopSearchRequest(base.padEnd(300, 'x')).kind, 'results');
  assert.equal(parseLineShopSearchRequest(base.padEnd(301, 'x')).kind, 'invalid');
  for (const data of ['jd=shop_search&query=a&query=b', 'jd=shop_search&query=%ZZ',
    'jd=shop_search&query=%FF', 'jd=shop_search_product&query=a&variant=abc',
    'jd=shop_search_product&query=a&variant=' + '9'.repeat(21),
    'jd=shop_search&query=a&jd=shop_search_product']) {
    assert.equal(parseLineShopSearchRequest(data).kind, 'invalid');
  }
});

it('checks session before any search catalog read including prompt, detail and retry', async () => {
  let catalogReads = 0;
  const counted = async () => { catalogReads++; return products; };
  const requests = [parseLineShopSearchRequest('jd=shop_search'), request(), request(location, '105')];
  for (const state of [
    { ...snapshot, flow: 'register', step: 'name' },
    { ...snapshot, flow: 'jiba_unbox', step: 'ASK_PRODUCT' },
    { ...snapshot, step: 'ASK_NAME' },
    { ...snapshot, step: 'PAUSED_CONFIRM_ORDER' },
    { ...snapshot, flow: 'unknown', recent: false },
    { ...snapshot, knownStep: false, recent: false },
    { ...snapshot, knownTime: false },
  ]) {
    for (const req of requests) assert.equal((await resolveLineShopSearchPostback(req, async () => state, counted)).kind, 'blocked');
  }
  for (const req of requests) assert.equal((await resolveLineShopSearchPostback(req, async () => { throw Error('DB'); }, counted)).kind, 'session_unavailable');
  assert.equal(catalogReads, 0);
  assert.equal((await resolveLineShopSearchPostback(request(), async () => snapshot, counted)).kind, 'list');
  assert.equal((await resolveLineShopSearchPostback(request(), async () => ({ ...snapshot, flow: 'register', step: 'name', recent: false }), counted)).kind, 'list');
  assert.equal(catalogReads, 2);
});

it('separates catalog error from stale variant, clamps page, rejects hidden and out-of-query variants', async () => {
  const failure = await resolveLineShopSearchPostback(request(location, '105'), idle, async () => { throw Error('catalog'); });
  if (failure.kind !== 'catalog_unavailable') return assert.fail();
  assert.ok(JSON.stringify(buildShopSearchFailureMessages(failure.location)).includes(buildLineShopSearchData(location)));
  const stale = await resolveLineShopSearchPostback(request(location, '105'), idle, async () => products.map(p => p.variantId === '105' ? { ...p, websiteOnly: true } : p));
  if (stale.kind !== 'stale') return assert.fail();
  assert.deepEqual(stale.location, { query: '雞霸', page: 1 });
  assert.equal(stale.products.length, 5);
  assert.equal((await resolveLineShopSearchPostback(request(location, '111'), idle, loadProducts)).kind, 'stale');
  assert.equal((await resolveLineShopSearchPostback(request(location, '105'), idle, async () => [])).kind, 'stale');
});


it('inspects every emitted postback on results, detail, empty and error pages', () => {
  function inspect(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(inspect); return; }
    const item = value as Record<string, unknown>;
    if (item.type === 'postback') {
      assert.equal(typeof item.data, 'string');
      const data = item.data as string;
      assert.ok(data.length <= 300);
      assert.doesNotMatch(data, /jd=shop_add(?:&|$)/);
    }
    Object.values(item).forEach(inspect);
  }
  const fixtures = [
    buildShopProductMessages('all', products, { search: location.query, page: 2 }),
    buildShopProductDetailMessages(products[5], 'all', location),
    buildShopProductMessages('all', [], { search: location.query }),
    buildShopSearchFailureMessages(location),
  ];
  fixtures.forEach(inspect);
  const empty = JSON.stringify(fixtures[2]);
  assert.match(empty, /LINE 可購商品中找不到符合的商品/);
  for (const action of ['shop_category&category=all', 'shop_category&category=group_buy', 'shop_support']) assert.ok(empty.includes('jd=' + action));
  const query = '🐶'.repeat(19) + 'a';
  assert.ok(normalizeLineShopSearchQuery(query));
  const data = buildLineShopSearchData({ query, page: 9999 }, '9'.repeat(20));
  assert.match(data, /^jd=shop_search_product/);
  assert.ok(data.length <= 300);
  assert.equal(parseLineShopSearch('找 ' + '牛'.repeat(21)), null);
  assert.equal(parseLineShopSearch('找 牛\u0001肉'), null);
});
