import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileHq, type HqInput } from '../partners/hq.ts'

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
const run = (...rows: HqInput[]) => reconcileHq(invites, rows, cutoff)
function lateRefund() {
  const x = sample()
  x.order.paymentStatus = 'partial'
  x.evidence.sourceUpdatedAt = cutoff + day
  x.evidence.basket.refunds = [refund]
  return x
}

test('HQ matches net Shopify and gross LINE independently, excluding buyer freight', () => {
  const line = sample('B')
  Object.assign(line.order, { source: 'line', externalStore: 'line-chat', subtotal: 330 })
  line.evidence.source = 'line'
  const r = run(sample(), line)
  assert.deepEqual(r.blocked, [])
  assert.deepEqual(r.preview.orders.map(o => o.totalTwd), [28, 28])
  assert.equal(r.preview.totalTwd, 56)
  assert.doesNotMatch(JSON.stringify(r), /external-1|buyer-private|FUR001/)
})

test('cross-channel retries count once and late refund preserves prior preview, flooring each line', () => {
  const web = sample()
  const chat = sample()
  chat.evidence.source = 'line'
  const prior = run(web, chat, web)
  assert.equal(prior.preview.totalTwd, 28)
  const late = lateRefund()
  const next = reconcileHq(invites, [late, web, chat, late], cutoff + day)
  assert.deepEqual(next, reconcileHq(invites, [web, late], cutoff + day))
  assert.deepEqual(next.preview.orders[0].detail?.trial?.rows.map(r => r.twd), [12, 14])
  assert.equal(next.preview.totalTwd, 26)
  assert.equal(prior.preview.totalTwd, 28)
  assert.equal(run(web, late).preview.totalTwd, 0)
})

test('same shop and external ID blocks both HQ orders without transferring a refund', () => {
  const a = lateRefund(), b = sample('B'), other = sample('C')
  other.order.externalStore = 'elsewhere.invalid'
  const result = run(a, b, other)
  assert.deepEqual(result.blocked, ['A','B'].map(hqOrder => ({ hqOrder, reasons: ['HOLD_MAPPING'] })))
  assert.equal(result.preview.totalTwd, 28)
  assert.deepEqual(result, run(other, b, a, b))
  const changed = sample()
  changed.order.externalOrderId = 'different'
  assert.equal(run(sample(), changed).blocked[0].reasons[0], 'HOLD_MAPPING')
})

test('source time required: importing two days late could exclude a six-day click or accept a later click', () => {
  const row = sample()
  assert.equal(run(row).preview.totalTwd, 28)
  row.order.orderedAt = new Date(t + 2 * day)
  assert.deepEqual(run(row).blocked[0].reasons, ['HOLD_ORIGINAL_TIME'])
  row.evidence.clicks = [{ ...click, at: t + day }]
  assert.equal(run(row).preview.totalTwd, 0)
  row.order.orderedAt = new Date(t)
  assert.equal(run(row).preview.orders[0].reason, 'NO_VALID_CLICK')
  row.evidence.orderedAt = NaN
  assert.deepEqual(run(row).blocked[0].reasons, ['HOLD_ORIGINAL_TIME'])
})

test('last actual customer receipt controls the boundary, incomplete or duplicated parcels cannot qualify', () => {
  const row = sample()
  assert.equal(reconcileHq(invites, [row], cutoff - 1).preview.orders[0].reason, 'WAIT')
  assert.equal(run(row).preview.totalTwd, 28)
  const first = row.evidence.parcels![0]
  row.evidence.parcels = [first, { id: 'store-arrival', customerReceivedAt: null }]
  assert.equal(run(row).preview.orders[0].reason, 'HOLD_RECEIPT')
  for (const parcels of [null, [], [first, first]]) {
    row.evidence.parcels = parcels
    assert.deepEqual(run(row).blocked[0].reasons, ['HOLD_MANIFEST'])
  }
})

test('bad control totals, ambiguous payment or lines cannot fall back to an older good version', () => {
  const changes: ((r: HqInput) => void)[] = [
    r => { r.order.subtotal = 330 }, r => { r.order.total = 357.001 },
    r => { r.order.shippingFee = 59.99 }, r => { r.order.discount = 0 },
    r => { r.order.items[0].isGift = true }, r => { r.order.items[0].orderId = 'B' },
    r => { r.order.paymentStatus = 'partial' }, r => { r.order.paymentStatus = 'unpaid' },
    r => { r.order.deletedAt = new Date(t) }, r => { r.order.status = 'cancelled' },
    r => { r.evidence.originalPaymentVerified = false }, r => { r.evidence.currency = 'USD' },
    r => { r.evidence.hqOrder = 'B' }, r => { r.order.externalOrderId = null },
  ]
  for (const change of changes) {
    const row = sample()
    change(row)
    const result = run(sample(), row)
    assert.ok(result.blocked.length)
    assert.equal(result.preview.totalTwd, 0)
  }
  const partial = lateRefund()
  partial.evidence.originalPaymentVerified = false
  assert.deepEqual(run(partial).blocked[0].reasons, ['HOLD_PAYMENT'])
})

test('unknown refund allocation or subsidy stays on hold and never mutates evidence', () => {
  const row = sample()
  row.evidence.basket.refunds = [{ ...refund, parts: [] }]
  const before = structuredClone(row)
  assert.equal(run(row).preview.orders[0].reason, 'HOLD_REFUND')
  assert.deepEqual(row, before)
  row.evidence.basket.refunds = []
  row.evidence.basket.shippingSubsidy = null
  assert.equal(run(row).preview.orders[0].reason, 'HOLD_AMOUNTS')
})

test('a later revision cannot silently drop a parcel to start the clock early', () => {
  const prior = sample(), next = sample()
  prior.evidence.parcels = [prior.evidence.parcels![0], { id: 'q', customerReceivedAt: null }]
  next.evidence.parcels = [next.evidence.parcels![0]]
  next.evidence.sourceUpdatedAt! += day
  assert.deepEqual(run(prior, next).blocked[0].reasons, ['HOLD_MANIFEST'])
  assert.deepEqual(run(prior, next), run(next, prior))
})

test('same purchase on one line gives 27 after a merchandise refund or 29 with freight-only refund', () => {
  const row = sample()
  row.order.items = [{ ...row.order.items[0], subtotal: 330 }]
  row.evidence.basket.lines = [{ ...row.evidence.basket.lines[0], gross: 33000, cost: 13000 }]
  row.evidence.basket.refunds = [refund]
  assert.equal(run(row).preview.totalTwd, 27)
  // Upstream has explicitly verified zero merchandise refunds and updated the subsidy.
  row.evidence.basket.refunds = []
  row.evidence.basket.shippingSubsidy = 2000
  assert.equal(run(row).preview.totalTwd, 29)
})
