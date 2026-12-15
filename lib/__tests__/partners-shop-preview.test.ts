import test from 'node:test'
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
