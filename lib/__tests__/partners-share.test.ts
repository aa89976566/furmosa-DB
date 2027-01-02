import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { previewCredit, type CreditEvent } from '../partners/credit-ledger.ts'
import { authorTermsDigest, previewAuthorShares } from '../partners/author-split.ts'
import { currentShareMatches, reviewDigest } from '../partners/catalog.ts'
import { reconcileHq, type HqInput } from '../partners/hq.ts'
import { memberEarnings } from '../partners/earnings.ts'
import { demoLinks, catalog, article, member } from './share-fixture.ts'
import { shareUrl } from '../partners/referral.ts'

const html = readFileSync('docs/partners/FURMOSA-Share.html', 'utf8')
function setup(navigator: object) {
  const elements: Record<string, any> = {}
  for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) {
    elements[id] = { style: {}, setAttribute() {}, focus() {}, select(){this.selected=true},
      showModal(){this.open=true}, close(){this.open=false} }
  }
  runInNewContext(html.split('<script>')[1].split('</script>')[0], {
    navigator, document: { getElementById: (id: string) => elements[id] },
  })
  elements.open.onclick()
  return elements
}

test('demo copy matches both shareUrl paths without production traffic', async () => {
  let copied = ''
  const ui = setup({clipboard:{writeText:(url:string)=>{copied=url}}})
  assert.equal(demoLinks.length, 2)
  for (const [i,path] of ['/products/chicken','/blogs/pet/senior'].entries()) {
    await ui.copy.onclick()
    const expected = shareUrl([{member:'m',code:'DEMO26',from:0,until:null}], 'm',path,1)
    assert.equal(copied,demoLinks[i])
    const plain = new URL(copied)
    plain.searchParams.delete('fm_rev')
    assert.equal(plain.href,expected?.replace('furmosa.com','furmosa.invalid'))
    const content = JSON.parse(catalog.records[i].content)
    assert.equal(ui.title.textContent, content.title)
    if (i === 1) assert.equal(ui.desc.textContent, content.body)
    else assert.ok(ui.desc.textContent.includes('NT$' + content.priceTwd))
    assert.match(ui.status.textContent,/已複製/)
    ui.close.onclick()
    ui.story.onclick()
    ui.open.onclick()
  }
})
test('unavailable share and clipboard denial preserve manual copy',async()=>{
  const ui=setup({})
  await ui.share.onclick()
  assert.match(ui.status.textContent,/不支援/)
  await ui.copy.onclick()
  assert.ok(ui.link.selected)
  assert.equal(ui.copy.disabled,false)
})
test('native share includes disclosure and cancellation does not copy',async()=>{
  const ui=setup({share: async (data:{text:string;url:string})=>{
    assert.match(data.text,/獎勵/)
    assert.match(data.url,/invalid\/products/)
    throw {name:'AbortError'}
  }})
  await ui.share.onclick()
  assert.match(ui.status.textContent,/已取消/)
  assert.equal(ui.link.selected,undefined)
  assert.equal(ui.share.disabled,false)
})
test('a late native result cannot overwrite a different panel', async()=>{
  let finish!: () => void
  const ui=setup({share:()=>new Promise<void>(resolve=>{finish=resolve})})
  const pending=ui.share.onclick()
  assert.ok(ui.copy.disabled)
  ui.close.onclick()
  ui.story.onclick()
  ui.open.onclick()
  finish()
  await pending
  assert.equal(ui.status.textContent,'')
  assert.match(ui.link.value,/blogs/)
})

test('copied article → verified touch → HQ → member and alternative author estimates, never credit', async () => {
  let copied = ''
  const ui = setup({ clipboard: { writeText: (s: string) => { copied = s } } })
  ui.close.onclick()
  ui.story.onclick()
  ui.open.onclick()
  await ui.copy.onclick()
  assert.equal(new URL(copied).hostname, 'furmosa.invalid')
  // Only restore the canonical origin for in-memory comparison. No network.
  const url = copied.replace('furmosa.invalid','furmosa.com')
  const day = 86400000
  const t = Date.parse('2026-12-10T00:00:00+08:00')
  const at = t - 7 * day
  const mature = t + 17 * day
  assert.ok(currentShareMatches(catalog, article, member, at, url))
  const { tenant } = article
  const terms = { tenant, articleId: article.id, revisionDigest: reviewDigest(article),
    version: 'example', approvedAt: at, approvedBy: catalog.owner,
    shares: [{ author: 'writer', bps: 6000 }, { author: 'artist', bps: 4000 }] }
  // Verified identity, time, order and click IDs come from synthetic server evidence.
  const touch = { id: 'touch', buyer: 'buyer', at, code: new URL(url).searchParams.get('ref')! }
  const link = { tenant, store: 'shop.invalid', hqOrder: 'order', clickId: touch.id,
    url, termsDigest: authorTermsDigest(terms) }
  const web: HqInput = {
    order: { id: link.hqOrder, externalStore: link.store, externalOrderId: 'external', source: 'shopify',
      orderedAt: new Date(t), deletedAt: null, status: 'completed', paymentStatus: 'paid',
      subtotal: 297, discount: 33, shippingFee: 60, total: 357,
      items: ['a','b'].map(id => ({ id, orderId: link.hqOrder, subtotal: 165, isGift: false })) },
    evidence: { hqOrder: link.hqOrder, source: 'shopify', orderedAt: t, buyer: touch.buyer,
      clicks: [], currency: 'TWD', originalPaymentVerified: true, sourceUpdatedAt: t + 3 * day,
      parcels: [{ id: 'p', customerReceivedAt: t + day }, { id: 'q', customerReceivedAt: t + 3 * day }],
      basket: { groupBuy: false, merchandisePaid: 29700, discount: 3300, shippingSubsidy: 6000,
        refunds: [], lines: ['a','b'].map(id => ({ id, category: 'own', gross: 16500, cost: 6500, fees: 100 })) } },
  }
  const chat = structuredClone(web)
  chat.evidence.source = 'line'
  chat.evidence.clicks = [touch]
  const refund = structuredClone(web)
  refund.order.paymentStatus = 'partial'
  refund.evidence.sourceUpdatedAt = mature + day
  refund.evidence.basket.refunds = [{ id: 'refund', cents: 2000, parts: [{ lineId: 'a', cents: 2000 }] }]
  function evaluate(rows: HqInput[], asOf: number) {
    const report = reconcileHq(catalog.invites, rows, asOf)
    const split = previewAuthorShares(tenant, catalog, rows, [link], [terms], asOf)
    const estimates = catalog.invites.map(i => memberEarnings({
      subject: i.member, scope: 'partners:read-own', expiresAt: asOf + 1,
    }, report, asOf))
    assert.equal(report.preview.orders.length, 1)
    assert.equal(split.ceilingTwd, report.preview.totalTwd)
    assert.equal(split.assignedTwd + split.unassignedTwd, split.ceilingTwd)
    assert.equal(estimates.length, 30)
    assert.equal(estimates[0]?.estimateTwd, split.ceilingTwd)
    assert.ok(estimates.slice(1).every(v => v?.estimateTwd === 0))
    return { split, estimate: estimates[0], detail: report.preview.orders[0].detail }
  }
  assert.equal(evaluate([chat,web], mature - 1).split.orders[0].reason, 'WAIT')
  const prior = evaluate([chat,web,chat], mature)
  const next = evaluate([refund,chat,web,refund], mature + day)
  assert.deepEqual(next, evaluate([web,refund,chat], mature + day))
  assert.deepEqual(next.detail?.allocations.map(a => [a.discount,a.shipping,a.refunded]),
    [[1650,3000,2000],[1650,3000,0]])
  assert.deepEqual([prior.estimate?.estimateTwd,prior.split.assignedTwd,prior.split.unassignedTwd], [28,26,2])
  assert.deepEqual([next.estimate?.estimateTwd,next.split.assignedTwd,next.split.unassignedTwd], [26,24,2])
  const account = { tenant, member }
  const read = (events: CreditEvent[]) => previewCredit(
    { ...account, scope: 'credit:read-own', expiresAt: mature + 2 * day },
    { ...account, asOf: mature + day, through: events.length, events }, mature + day)
  assert.equal(read([])?.balanceCents, 0)
  for (const result of [next.split,next.estimate])
    assert.equal(read([result as unknown as CreditEvent])?.status, 'HOLD')

  const changed = { ...catalog, records: [{ ...article, content: '修訂待審' }] }
  assert.equal(currentShareMatches(changed, article, member, at, url), false)
  const stale = previewAuthorShares(tenant, changed, [chat,web], [link], [terms], mature)
  assert.equal(stale.orders[0].reason, 'HOLD_ARTICLE')
  assert.equal(stale.assignedTwd, 0)
  assert.deepEqual(evaluate([web,chat], mature), prior)
})
