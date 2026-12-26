import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { approvedShare, reviewDigest, type ShareCatalog } from '../partners/catalog.ts'
import type { HqInput } from '../partners/hq.ts'
import { authorTermsDigest, previewAuthorShares, type AuthorTerms } from '../partners/author-split.ts'

const day = 86400000
const t = Date.parse('2026-12-07T10:00:00+08:00')
const cutoff = t + 17 * day
const invites = [{ member: 'A', code: 'FUR001', from: 0, until: null }]
const click = { id: 'one', at: t - 6 * day, buyer: 'buyer-private', code: 'FUR001' }
const refund = { id: 'r', cents: 2000, parts: [{ lineId: 'a', cents: 2000 }] }
function sample(id = 'A'): HqInput {
  return {
    order: { id, externalStore: 'test.invalid', externalOrderId: 'external-1', source: 'shopify',
      orderedAt: new Date(t), deletedAt: null, status: 'completed', paymentStatus: 'paid',
      subtotal: 297, discount: 33, shippingFee: 60, total: 357,
      items: ['a','b'].map(line => ({ id: line, orderId: id, subtotal: 165, isGift: false })) },
    evidence: { hqOrder: id, source: 'shopify', orderedAt: t, buyer: click.buyer, clicks: [click],
      currency: 'TWD', originalPaymentVerified: true, sourceUpdatedAt: t + 3 * day,
      parcels: [{ id: 'p', customerReceivedAt: t + day }, { id: 'q', customerReceivedAt: t + 3 * day }],
      basket: { groupBuy: false, merchandisePaid: 29700, discount: 3300, shippingSubsidy: 0,
        refunds: [], lines: ['a','b'].map(line => ({
          id: line, category: 'own', gross: 16500, cost: 6500, fees: 100,
        })) } },
  }
}

const tenant = 'demo'
const article = { tenant, id: 'walk', kind: 'officialArticle', revision: 1,
  submitter: 'writer', path: '/blogs/diary/walk', content: '午後散步' } as const
const digest = reviewDigest(article)
const records = [{ ...article, approval: { digest, reviewer: 'editor', at: 1 },
  publication: { digest, publisher: 'owner', at: 2 } }]
const catalog: ShareCatalog = { invites, records, owner: 'owner' }
const terms: AuthorTerms = { tenant, articleId: article.id, revisionDigest: digest,
  version: 'example-only', approvedAt: click.at, approvedBy: 'owner',
  shares: [{ author: 'writer', bps: 6000 }, { author: 'artist', bps: 4000 }] }
const url = approvedShare(catalog, article, 'A', click.at).url!
const link = { tenant, store: 'test.invalid', hqOrder: 'A', clickId: click.id, url,
  termsDigest: authorTermsDigest(terms) }
const run = (rows = [sample()], links = [link], plans = [terms], at = cutoff, c = catalog) =>
  previewAuthorShares(tenant, c, rows, links, plans, at)
function late(cents = refund.cents) {
  const x = sample()
  x.order.paymentStatus = 'partial'
  x.evidence.sourceUpdatedAt = cutoff + day
  x.evidence.basket.refunds = [{ id: 'r', cents, parts: [{ lineId: 'a', cents }] }]
  return x
}

test('split only inside the reconciled ceiling, floor per author per line, retain remainder', () => {
  const r = run()
  assert.equal(r.kind, 'ESTIMATE_ONLY')
  assert.deepEqual([r.ceilingTwd,r.assignedTwd,r.unassignedTwd], [28,26,2])
  assert.deepEqual(r.authors, [{ author: 'artist', twd: 10 }, { author: 'writer', twd: 16 }])
  assert.deepEqual(r.orders[0].lines.map(l => [l.ceilingTwd,l.unassignedTwd]), [[14,1],[14,1]])
  assert.equal(r.orders[0].termsDigest, link.termsDigest)
  assert.doesNotMatch(JSON.stringify(r), /buyer-private|external-1|FUR001|https:|午後散步/)
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.orders[0].lines[0].amounts[0]))
})

test('cross-channel retries, reordered shares and replayed links never multiply totals', () => {
  const chat = sample()
  chat.evidence.source = 'line'
  const reverse = { ...terms, shares: [...terms.shares].reverse() }
  assert.equal(authorTermsDigest(reverse), link.termsDigest)
  assert.deepEqual(run([chat,sample(),chat],[link,link],[reverse,terms]), run())
})

test('late partial refund replaces the estimate, retaining a frozen historical result', () => {
  const before = run()
  const after = run([late(),sample(),late()], [link], [terms], cutoff + day)
  assert.deepEqual(after, run([sample(),late()], [link], [terms], cutoff + day))
  assert.deepEqual([after.ceilingTwd,after.assignedTwd,after.unassignedTwd], [26,24,2])
  assert.deepEqual(after.authors.map(x => x.twd), [9,15])
  assert.equal(before.assignedTwd, 26)
  assert.equal(run([sample(),late()]).assignedTwd, 0)
  assert.equal(run([sample(),late(),late(1000)],[link],[terms],cutoff + day).assignedTwd, 0)
  assert.equal(run([late(14851)],[link],[terms],cutoff + day).assignedTwd, 0)
})

test('no order, unpaid, organic, group, self and immature orders create no shares', () => {
  assert.deepEqual(run([]).orders, [])
  assert.equal(run([sample()],[link],[terms],cutoff - 1).orders[0].reason, 'WAIT')
  for (const change of [
    (x: HqInput) => { x.evidence.originalPaymentVerified = false },
    (x: HqInput) => { x.evidence.clicks = [] },
    (x: HqInput) => { x.evidence.basket.groupBuy = true },
    (x: HqInput) => { x.evidence.buyer = 'A'; x.evidence.clicks = [{ ...click, buyer: 'A' }] },
    (x: HqInput) => { x.evidence.basket.refunds = null },
    (x: HqInput) => { x.evidence.parcels = null },
  ]) {
    const x = sample()
    change(x)
    assert.deepEqual(run([x]).authors, [])
  }
})

test('each excluded or held line remains zero, without transferring its amount', () => {
  for (const patch of [{ cost: null }, { fees: null }, { cost: 14850 }, { category: 'other' as const }]) {
    const x = sample()
    x.evidence.basket.lines = [{ ...x.evidence.basket.lines[0], ...patch }, x.evidence.basket.lines[1]]
    const r = run([x])
    assert.equal(r.assignedTwd, 13)
    assert.deepEqual(r.orders[0].lines.map(l => l.ceilingTwd), [0,14])
  }
})

test('only the final unambiguous checkout click may supply the article', () => {
  const x = sample()
  x.evidence.clicks = [click, { ...click, id: 'two' }]
  assert.equal(run([x]).orders[0].reason, 'HOLD_CLICK')
  x.evidence.clicks = [click, { ...click, id: 'two', at: click.at + 1 }]
  assert.equal(run([x]).orders[0].reason, 'HOLD_LINK')
  assert.equal(run([x],[{ ...link, clickId: 'two' }]).assignedTwd, 26)
})

test('mismatched or conflicting bindings, stale article and non-owner publication fail closed', () => {
  for (const patch of [{ tenant: 'x' }, { store: 'else' }, { hqOrder: 'B' }, { url: url + 'x' },
    { termsDigest: 'missing' }]) assert.equal(run([sample()],[{ ...link, ...patch }]).assignedTwd, 0)
  assert.equal(run([sample()],[link,{ ...link, url: 'different' }]).orders[0].reason,'HOLD_LINK')
  const row = records[0]
  for (const record of [{ ...row, content: 'changed' },
    { ...row, publication: { ...row.publication, publisher: 'editor' } }])
    assert.equal(run([sample()],[link],[terms],cutoff,{ ...catalog, records: [record] }).assignedTwd, 0)
})

test('require an explicit approved plan with unique, independent authors and bounded integer bps', () => {
  assert.equal(run([sample()],[link],[]).assignedTwd, 0)
  for (const patch of [{ approvedAt: click.at + 1 }, { approvedBy: 'writer' }, { tenant: 'else' },
    { revisionDigest: 'b'.repeat(64) }, { shares: [] }, { shares: [...terms.shares, { author: 'third', bps: 1 }] },
    { shares: [{ author: 'writer', bps: 100 }, { author: 'writer', bps: 500 }] },
    ...['', 'owner', click.buyer].map(author => ({ shares: [{ author, bps: 10000 }] })),
    ...[0, -1, 0.1, NaN, 10001].map(bps => ({ shares: [{ author: 'writer', bps }] }))]) {
    const plan = { ...terms, ...patch }
    assert.equal(run([sample()],[{ ...link, termsDigest: authorTermsDigest(plan) }],[plan]).assignedTwd, 0)
  }
})

test('reusing a version with different terms holds, an unrelated newer version cannot rewrite history', () => {
  const changed = { ...terms, shares: [{ author: 'writer', bps: 5000 }] }
  assert.equal(run([sample()],[link],[changed]).assignedTwd, 0)
  assert.equal(run([sample()],[link],[changed,terms]).orders[0].reason,'HOLD_TERMS')
  assert.equal(run([sample()],[link],[terms,{ ...terms, shares: [] }]).orders[0].reason,'HOLD_TERMS')
  assert.deepEqual(run([sample()],[link],[{ ...changed, version: 'new' },terms]), run())
  const partial = run([sample()],[{ ...link, termsDigest: authorTermsDigest(changed) }],[changed])
  assert.deepEqual([partial.assignedTwd,partial.unassignedTwd], [14,14])
})

test('offline examples agree with the verified snapshots and cannot submit payments', () => {
  const page = readFileSync('docs/partners/FURMOSA-Author-Split.html','utf8')
  const samples = [run(), run([sample(),late()],[link],[terms],cutoff + day),
    run([sample()],[link],[terms],cutoff - 1), run([sample()],[link],[])]
  assert.deepEqual([...page.matchAll(/data-case="([^"]+)"/g)].map(m=>m[1]),samples.map(r=>{
    const twd = (who: string) => r.authors.find(a=>a.author===who)?.twd ?? 0
    return [r.orders[0].reason,r.ceilingTwd,twd('writer'),twd('artist'),r.unassignedTwd].join(',')
  }))
  assert.doesNotMatch(page,/fetch\(|https?:\/\/|innerHTML|localStorage|<form|buyer-private|FUR001/)
})

test('all basis point boundaries conserve per-line and batch ceilings without rounding up', () => {
  for (const bps of [1, 3333, 5000, 6667, 9999, 10000]) {
    const shares = [{ author: 'writer', bps }]
    if (bps < 10000) shares.push({ author: 'artist', bps: 10000-bps })
    const plan = { ...terms, shares }
    const proof = { ...link, termsDigest: authorTermsDigest(plan) }
    const r = run([sample()],[proof],[plan])
    assert.equal(r.assignedTwd + r.unassignedTwd, r.ceilingTwd)
    for (const row of r.orders[0].lines) {
      assert.equal(row.amounts.reduce((sum,s) => sum+s.twd,0) + row.unassignedTwd, row.ceilingTwd)
      for (const s of row.amounts) {
        assert.ok(s.twd * 10000 <= row.ceilingTwd * s.bps)
        assert.ok((s.twd + 1) * 10000 > row.ceilingTwd * s.bps)
      }
    }
  }
})
