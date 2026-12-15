import test from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { catalog, member } from './share-fixture.ts'
import { cutoff, day, lateRefund, sample, t } from './hq-fixture.ts'

const target = catalog.records.find(record => record.kind === 'product')!
const directory = { tenant: target.tenant, catalog }
const signer = createPreviewSigner(randomBytes(32))
const at = t - 7 * day
const grant = { tenant: target.tenant, subject: member, scope: 'partners:share-own', expiresAt: at }
const url = signer.issue(directory, target, grant, at - 1, at + day)!

function delivery(id: string, order = sample()): PreviewCheckout {
  const { clicks: _clicks, ...evidence } = order.evidence
  return {
    eventId: id,
    input: { order: order.order, evidence },
    touch: { id: `touch-${order.order.id}`, at, buyer: evidence.buyer!, target, url },
  }
}
const rehearse = (events: PreviewCheckout[], when = cutoff) =>
  rehearseCheckout(directory, signer.verify, events, when)

test('a verified product share survives repeated checkout and refund deliveries without double counting', () => {
  const checkout = delivery('checkout-event')
  const refund = delivery('refund-event', lateRefund())
  const line = structuredClone(checkout)
  line.input.evidence.source = 'line'

  assert.equal(rehearse([line, checkout, checkout], cutoff - 1).preview.totalTwd, 0)
  const initial = rehearse([line, checkout, checkout])
  assert.deepEqual(initial.blocked, [])
  assert.equal(initial.preview.orders.length, 1)
  assert.equal(initial.preview.orders[0].partner, member)
  assert.equal(initial.preview.totalTwd, 28)

  const updated = rehearse([refund, line, checkout, refund], cutoff + day)
  assert.equal(updated.preview.orders.length, 1)
  assert.equal(updated.preview.totalTwd, 26)
  assert.equal(rehearse([checkout, refund, line], cutoff + day).preview.totalTwd, 26)
})

test('missing signatures or buyer mismatch hold the order even if checkout was redelivered', () => {
  const unsigned = delivery('unsigned')
  unsigned.touch!.url = url.split('&sig=')[0]
  const mismatch = delivery('wrong-buyer')
  mismatch.touch!.buyer = 'another-test-buyer'
  for (const events of [[unsigned, mismatch, unsigned], [mismatch, unsigned]]) {
    const r = rehearse(events)
    assert.deepEqual(r.blocked,
      [{ hqOrder: 'A', reasons: ['INVALID_SHARE_LINK', 'UNVERIFIED_BUYER'] }])
    assert.equal(r.preview.totalTwd, 0)
  }
  assert.deepEqual(rehearse([mismatch, mismatch]).blocked,
    [{ hqOrder: 'A', reasons: ['UNVERIFIED_BUYER'] }])
})

test('event conflicts hold both affected orders while an unrelated checkout still reconciles', () => {
  const first = delivery('reused-id')
  const second = delivery('reused-id', sample('B'))
  const independent = delivery('independent-id', sample('C'))
  independent.input.order.externalOrderId = 'external-3'
  const missing = delivery('', sample('D'))
  for (const events of [[first, second, independent, missing], [missing, independent, second, first]]) {
    const r = rehearse(events)
    assert.deepEqual(r.blocked, [
      { hqOrder: 'A', reasons: ['CHECKOUT_EVENT_CONFLICT'] },
      { hqOrder: 'B', reasons: ['CHECKOUT_EVENT_CONFLICT'] },
      { hqOrder: 'D', reasons: ['MISSING_EVENT_ID'] },
    ])
    assert.equal(r.preview.orders.length, 1)
    assert.equal(r.preview.totalTwd, 28)
  }
})

test('missing history on one channel holds a signed order, explicit empty history does not', () => {
  const web = delivery('shared')
  const chat = structuredClone(web)
  chat.input.evidence.source = 'line'
  chat.touch = null
  assert.equal(rehearse([web, chat]).preview.orders[0].reason, 'MISSING_HISTORY')
  assert.equal(rehearse([chat]).preview.orders[0].reason, 'MISSING_HISTORY')
  chat.historyComplete = true
  assert.equal(rehearse([chat]).preview.orders[0].reason, 'ORGANIC')
  assert.equal(rehearse([web, chat]).preview.totalTwd, 28)
  const other = delivery('shared', sample('B'))
  other.input.order.externalOrderId = 'distinct'
  other.input.evidence.source = 'line'
  assert.equal(rehearse([web, other]).preview.totalTwd, 56)
})

test('staff review counts unique orders, separates missing evidence and shows only current money', () => {
  function row(id: string) {
    const x = delivery(id, sample(id))
    x.input.order.externalOrderId = 'synthetic-' + id
    return x
  }
  const a = row('A'), b = row('B'), unsigned = row('C'), mismatch = row('C')
  b.eventId = a.eventId
  unsigned.touch!.url = url.split('&sig=')[0]
  mismatch.eventId = 'mismatch'
  mismatch.touch!.buyer = 'other'
  const missing = row('D'), chat = row('D'), organic = row('E')
  chat.input.evidence.source = 'line'
  chat.touch = organic.touch = null
  organic.historyComplete = true
  const first = row('F'), late = row('F')
  late.eventId = 'late'
  late.input.order.paymentStatus = 'partial'
  late.input.evidence.basket = lateRefund().evidence.basket
  late.input.evidence.sourceUpdatedAt = cutoff + day
  const batch = [a,b,unsigned,mismatch,missing,chat,organic,first,late,late]
  const report = rehearse(batch, cutoff + day)
  assert.deepEqual(report, rehearse([...batch].reverse(), cutoff + day))
  assert.equal(rehearse([first]).preview.totalTwd, 28)
  assert.equal(report.preview.totalTwd, 26)
  const expected = new Map([
    ...report.blocked.map(r => [r.hqOrder, [r.reasons.join(' '), 'hold', null]] as const),
    ...report.preview.orders.map(r => [r.hqOrder, [r.reason,
      r.reason === 'TRIAL' ? 'ok' : r.reason === 'ORGANIC' ? 'skip' : 'hold',
      r.totalTwd ? String(r.totalTwd) : null]] as const),
  ])
  const html = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
  assert.doesNotMatch(html, /buyer-private|DEMO26|sig=|https?:|<form|fetch\(/)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(html, { runScripts: 'outside-only' })
  try {
    const doc: Document = dom.window.document
    dom.window.eval(doc.querySelector('script')!.textContent!)
    const cards = Array.from(doc.querySelectorAll('details'))
    assert.equal(cards.length, 6)
    for (const card of cards) {
      const id = card.querySelector('summary')!.textContent!.split(' ')[1][0]
      assert.deepEqual([card.dataset.reason, card.dataset.state, card.getAttribute('data-twd')], expected.get(id))
      expected.delete(id)
    }
    assert.equal(expected.size, 0)
    assert.equal(doc.querySelector('#stats')!.textContent, '待查核 4 筆　已試算 1 筆　略過 1 筆')
    for (const [filter,count] of [['hold',4],['skip',1],['ok',1],['all',6]] as const) {
      doc.querySelector<HTMLButtonElement>('[data-filter="' + filter + '"]')!.click()
      assert.equal(cards.filter(c => !c.hidden).length, count)
      assert.equal(doc.querySelector('#total')!.textContent, 'NT$26')
      assert.equal(doc.querySelector('#count')!.textContent, '顯示 ' + count + ' / 6 筆')
    }
    cards[0].querySelector('summary')!.click()
    assert.equal(cards[0].open, true)
  } finally { dom.window.close() }
})
