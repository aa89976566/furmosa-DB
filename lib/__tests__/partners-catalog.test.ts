import test from 'node:test'
import assert from 'node:assert/strict'
import { approvedShare, currentShareMatches, reviewDigest, type CatalogRecord,
  type ReviewSnapshot, type ShareCatalog } from '../partners/catalog.ts'

const t = Date.parse('2026-12-15T00:00:00+08:00')
const product: ReviewSnapshot = {
  tenant: 'shop-a', id: 'item-1', kind: 'product', revision: 1, submitter: 'vendor-a',
  path: '/products/雞霸', content: '{"title":"雞霸","price":165,"image":"front-v1"}',
}
const article: ReviewSnapshot = {
  ...product, kind: 'officialArticle', path: '/blogs/匠子閱寵/散步', content: '陪老狗散步',
}
function released(s: ReviewSnapshot): CatalogRecord {
  const digest = reviewDigest(s)
  return { ...s, approval: { digest, reviewer: 'editor', at: t - 2 },
    publication: { digest, publisher: 'owner', at: t - 1 } }
}
const live = released(product)
const story = released(article)
function catalog(...records: CatalogRecord[]): ShareCatalog {
  return { records, owner: 'owner',
    invites: [{ member: 'private-member', code: 'FUR001', from: t, until: t + 10 }] }
}
function generate(record: CatalogRecord) {
  return approvedShare(catalog(record), record, 'private-member', t)
}

test('published versions use canonical product and article URLs with only code and digest', () => {
  const c = catalog(live, story)
  for (const target of [product, article]) {
    const link = approvedShare(c, target, 'private-member', t)
    assert.ok(link.url)
    const url = new URL(link.url)
    assert.equal(url.origin, 'https://furmosa.com')
    assert.equal(decodeURIComponent(url.pathname), target.path)
    assert.deepEqual([...url.searchParams], [['ref', 'FUR001'], ['fm_rev', reviewDigest(target)]])
    assert.equal(currentShareMatches(c, target, 'private-member', t, link.url), true)
    assert.equal(link.url.includes('private-member'), false)
  }
})

test('draft, self-review and future approvals cannot produce a link', () => {
  for (const approval of [null, { ...live.approval!, reviewer: live.submitter },
    { ...live.approval!, at: t + 1 }, { ...live.approval!, reviewer: '' }])
    assert.equal(generate({ ...live, approval }).reason, 'NOT_APPROVED')
})

test('scheduled, withdrawn or preapproval publication cannot be shared', () => {
  for (const publication of [null, { ...live.publication!, at: t + 1 },
    { ...live.publication!, at: t - 3 }])
    assert.equal(generate({ ...live, publication }).reason, 'NOT_PUBLIC')
  const url = generate(live).url!
  assert.equal(currentShareMatches(catalog({ ...live, publication: null }), product,
    'private-member', t, url), false)
})

test('only owner-published official articles qualify, including after a valid review', () => {
  const edited = { ...story, publication: { ...story.publication!, publisher: 'editor' } }
  assert.equal(generate(edited).reason, 'OWNER_REQUIRED')
  assert.equal(generate(edited).url, null)
})

test('edits, changed paths or resubmission invalidate old approvals and old links', () => {
  for (const change of [{ revision: 2 }, { content: product.content.replace('165', '160') },
    { path: '/products/new' }, { submitter: 'someone' }, { tenant: 'shop-b' }, { id: 'item-2' }])
    assert.equal(generate({ ...live, ...change }).reason, 'STALE_VERSION')
  const next = released({ ...product, revision: 2 })
  assert.equal(generate({ ...next, publication: live.publication }).reason, 'STALE_VERSION')
  assert.equal(generate({ ...next, approval: live.approval }).reason, 'STALE_VERSION')
  assert.equal(currentShareMatches(catalog(next), product, 'private-member', t, generate(live).url!), false)
  assert.ok(generate(next).url)
})

test('wrong tenant, duplicate targets and competing public paths fail closed', () => {
  const other = released({ ...product, tenant: 'shop-b' })
  assert.equal(approvedShare(catalog(other), product, 'private-member', t).url, null)
  assert.equal(approvedShare(catalog(live, live), product, 'private-member', t).reason, 'AMBIGUOUS_TARGET')
  assert.equal(approvedShare(catalog(live, other), product, 'private-member', t).reason, 'AMBIGUOUS_PATH')
})

test('untrusted paths, ineligible users and altered links do not qualify', () => {
  for (const path of ['/blogs/pet/dog', '/products/..', '/products/x?ref=OTHER1',
    '//other.example/products/x', '/products/x#y', '/products/%2Fadmin'])
    assert.equal(generate(released({ ...product, path })).url, null)
  const c = catalog(live)
  const url = generate(live).url!
  assert.equal(approvedShare(c, product, 'unknown', t).url, null)
  assert.equal(currentShareMatches(c, product, 'private-member', t + 10, url), false)
  for (const candidate of [url + '&ref=OTHER1', url.split('&')[0], url.replace('FUR001','OTHER1'),
    url.replace('furmosa.com','example.org')])
    assert.equal(currentShareMatches(c, product, 'private-member', t, candidate), false)
})
