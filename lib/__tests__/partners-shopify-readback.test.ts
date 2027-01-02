import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateShopifyReadback } from '../partners/shopify-readback.ts'
import type { DraftProbe } from '../partners/draft-preview.ts'

const t = Date.parse('2026-12-16T00:00:00+08:00')
const shop = 'gid://shopify/Shop/1'
const otherShop = 'gid://shopify/Shop/2'
const product = 'gid://shopify/Product/7'
const a = 'gid://shopify/Publication/8'
const b = 'gid://shopify/Publication/9'
const probe: DraftProbe = { key: 'synthetic-approved-version', ref: product, batch: 'synthetic-batch', checkedAt: t }
const row = (id: string, isPublished: boolean, publishDate: unknown = null) => ({
  publication: { id }, publishable: { id: product }, isPublished, publishDate,
})
function connection(nodes: unknown[], prefix: string, hasNextPage = false) {
  const edges = nodes.map((node, i) => ({ node, cursor: prefix + (i + 1) }))
  return { edges, pageInfo: { hasNextPage, endCursor: edges.at(-1)?.cursor ?? null } }
}
function page(kind: 'inventory' | 'product', offset: number, nodes: unknown[], prefix: string, after: string | null = null, next = false) {
  return {
    request: { kind, productId: kind === 'product' ? product : null, after, first: 2,
      catalogType: null, onlyPublished: kind === 'product' ? false : null, before: null, last: null, reverse: false },
    startedAt: t + offset, finishedAt: t + offset + 1,
    response: { data: { shop: { id: shop }, product: kind === 'product' ?
      { id: product, status: 'DRAFT', resourcePublicationsV2: connection(nodes, prefix, next) } : null,
      publications: kind === 'inventory' ? connection(nodes, prefix, next) : null },
      errors: [] as unknown[] },
  }
}
function pass(offset: number) {
  return { inventory: [page('inventory', offset, [{ id: a }], 'i', null, true),
    page('inventory', offset + 2, [{ id: b }], 'j', 'i1')],
    product: [page('product', offset + 4, [], 'p')] }
}
function sample() {
  return { probe: { ...probe }, scopes: ['read_products', 'read_publications'],
    passes: [pass(-50), pass(-20)] }
}
function check(input: unknown, expectedShop = shop) {
  return evaluateShopifyReadback(probe, expectedShop, input, 100)
}
function pending(input: unknown, reason: string) {
  assert.deepEqual(check(input), { code: 'PENDING', reason, observations: [] })
}
test('two isolated complete scans only establish not seen, never private or verified', () => {
  pending(sample(), 'NOT_SEEN_IN_OBSERVATION')
  const s = sample()
  s.passes.pop()
  pending(s, 'INCOMPLETE')
})
test('unfiltered inventory empty cannot be treated as coverage of every channel', () => {
  const s = sample()
  for (const p of s.passes) p.inventory = [page('inventory', p.inventory[0].startedAt - t, [], 'i')]
  pending(s, 'INCOMPLETE')
})
test('missing page, repeated cursor, non-contiguous request and extra page fail closed', () => {
  for (const change of [
    (s: ReturnType<typeof sample>) => s.passes[0].inventory.pop(),
    (s: ReturnType<typeof sample>) => { s.passes[0].inventory[1].request.after = 'other' },
    (s: ReturnType<typeof sample>) => { s.passes[0].inventory[1].response.data.publications!.edges[0].cursor = 'i1'; s.passes[0].inventory[1].response.data.publications!.pageInfo.endCursor = 'i1' },
    (s: ReturnType<typeof sample>) => s.passes[0].inventory.push(page('inventory', -45, [{ id: b }], 'k', 'j1')),
  ]) {
    const s = sample(); change(s); pending(s, 'INCOMPLETE')
  }
})
test('missing scope, query filters, onlyPublished default, stale or overlapping capture cannot yield not seen', () => {
  for (const change of [
    (s: ReturnType<typeof sample>) => s.scopes.pop(),
    (s: ReturnType<typeof sample>) => Object.assign(s.passes[0].inventory[0].request, { catalogType: 'APP' }),
    (s: ReturnType<typeof sample>) => Object.assign(s.passes[0].product[0].request, { onlyPublished: null }),
    (s: ReturnType<typeof sample>) => { s.passes[0].inventory[0].startedAt = t - 101 },
    (s: ReturnType<typeof sample>) => { s.passes[1].inventory[0].startedAt = s.passes[0].product[0].startedAt },
    (s: ReturnType<typeof sample>) => { s.passes[0].product[0].finishedAt = t + 1 },
  ]) {
    const s = sample(); change(s); pending(s, 'INCOMPLETE')
  }
})
test('inventory moving across pages or added between scans stays pending with different reason', () => {
  const s = sample()
  s.passes[1].inventory[1].response.data.publications!.edges[0].node = { id: 'gid://shopify/Publication/10' }
  pending(s, 'SCAN_CHANGED')
  const q = sample()
  q.passes[1].inventory[0].response.data.publications!.edges[0].node = { id: b }
  q.passes[1].inventory[1].response.data.publications!.edges[0].node = { id: a }
  pending(q, 'SCAN_CHANGED')
})
test('capture is bound to the exact approval, probe, shop and product, never the same local ID or price', () => {
  const s = sample()
  s.probe.key = 'different-version'
  pending(s, 'BINDING_MISMATCH')
  const f = sample()
  f.passes[0].product[0] = page('product', -46, [row(a, true)], 'p')
  // Same product number and price, but independent shop identity.
  const price = { variants: { nodes: [{ price: '390.00' }] } }
  Object.assign(f.passes[0].product[0].response.data.product!, price)
  const foreign = structuredClone(f)
  foreign.passes[0].product[0].response.data.shop.id = otherShop
  assert.equal(check(f).reason, 'PUBLISHED')
  pending(foreign, 'INCOMPLETE')
  const w = sample()
  w.passes[0].product[0] = page('product', -46, [{ ...row(a, true), publishable: { id: 'gid://shopify/Product/70' } }], 'p')
  pending(w, 'INCOMPLETE')
  assert.equal(check(sample(), otherShop).code, 'PENDING')
  const r = sample()
  r.probe.batch = 'previous'
  pending(r, 'BINDING_MISMATCH')
})
test('attributable published or staged association wins over incomplete or stale inventory and uncertain date', () => {
  for (const [isPublished, reason] of [[true, 'PUBLISHED'], [false, 'STAGED']] as const) {
    for (const date of [null, '2026-12-15T15:59:59Z', '2026-12-15T16:00:01Z', 'unknown']) {
      const s = sample()
      s.passes[0].inventory = []
      s.scopes = []
      s.passes[0].product = [page('product', -101, [row(a, isPublished, date)], 'p', null, true)]
      s.passes.pop()
      Object.assign(s.passes[0].product[0], { startedAt: null, finishedAt: null })
      const result = check(s)
      assert.equal(result.code, 'CONFLICT')
      assert.equal(result.reason, reason)
      assert.equal(result.observations.length, 1)
      assert.deepEqual(result.observations[0], { ...probe, channel: 'shopify-readback', published: isPublished, scheduled: !isPublished })
    }
  }
})
test('a later page conflict is not hidden by an earlier page or missing inventory', () => {
  const s = sample()
  s.passes[0].inventory = []
  s.passes[0].product = [page('product', -50, [null], 'p', null, true),
    page('product', -48, [row(b, false)], 'q', 'p1')]
  assert.equal(check(s).reason, 'STAGED')
  s.passes[1].product = [page('product', -10, [row(b, true)], 'p')]
  assert.equal(check(s).reason, 'PUBLISHED')
})
test('path-local errors on publishDate preserve conflict; missing paths or identity errors do not', () => {
  const path = ['product', 'resourcePublicationsV2', 'edges', 0, 'node']
  for (const [error, expected] of [
    [{ path: [...path, 'publishDate'] }, 'STAGED'],
    [{ path: ['product', 'status'] }, 'STAGED'],
    [{ path: [...path, 'publishable', 'id'] }, 'INCOMPLETE'],
    [{ path: [...path, 'isPublished'] }, 'INCOMPLETE'],
    [{ path: ['shop', 'id'] }, 'INCOMPLETE'],
    [{ message: 'unknown' }, 'INCOMPLETE'],
    [{ path: ['wrongRoot'] }, 'INCOMPLETE'],
    [{ path: ['product', 'unselectedField'] }, 'INCOMPLETE'],
  ] as const) {
    const s = sample()
    s.passes[0].product = [page('product', -46, [row(a, false)], 'p')]
    s.passes[0].product[0].response.errors = [error]
    assert.equal(check(s).reason, expected)
  }
  const s = sample()
  s.passes[0].inventory[0].response.errors = [{ message: 'unknown' }]
  pending(s, 'INCOMPLETE')
})
test('not-DRAFT status of the correct product is a conflict without publication proof', () => {
  const s = sample()
  s.passes[0].product[0].response.data.product!.status = 'ACTIVE'
  assert.equal(check(s).reason, 'NON_DRAFT')
  assert.equal(check(s).code, 'CONFLICT')
  s.passes[0].product[0].response.data.shop.id = otherShop
  pending(s, 'INCOMPLETE')
})
test('malformed scalar, unknown response or response with missing status fails closed', () => {
  for (const invalid of [null, undefined, [], {}, false]) assert.equal(check(invalid).code, 'PENDING')
  const s = sample()
  s.passes[0].product[0].response.data.product!.status = 'UNKNOWN'
  pending(s, 'INCOMPLETE')
})
