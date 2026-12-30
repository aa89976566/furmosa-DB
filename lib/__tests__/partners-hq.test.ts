import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { memberEarnings } from '../partners/earnings.ts'
import { reconcileHq, type HqInput } from '../partners/hq.ts'

import { day, t, cutoff, invites, click, refund, sample, lateRefund } from './hq-fixture.ts'

const run = (...rows: HqInput[]) => reconcileHq(invites, rows, cutoff)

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

const viewer = { scope: 'partners:read-own', subject: 'A', expiresAt: cutoff + 2 * day } as const
const expected = { kind: 'ESTIMATE_ONLY', asOfTaipei: '2026-12-24', estimateTwd: 28 }

test('member preview requires a current server grant even for historical results', () => {
  const report = run(sample())
  assert.equal(memberEarnings(null, report, cutoff), null)
  for (const subject of ['', ' ', ' A', 'A '])
    assert.equal(memberEarnings({ ...viewer, subject }, report, cutoff), null)
  for (const expiresAt of [NaN, cutoff, cutoff - 1])
    assert.equal(memberEarnings({ ...viewer, expiresAt }, report, cutoff), null)
  assert.equal(memberEarnings(viewer, report, cutoff - 1), null)
  assert.equal(memberEarnings(viewer, report, viewer.expiresAt), null)
  assert.equal(memberEarnings(viewer, report, NaN), null)
  // @ts-expect-error a different permission must not expose a preview at runtime either
  assert.equal(memberEarnings({ ...viewer, scope: 'hq' }, report, cutoff), null)
})

test('member view ignores target overrides, other partners, HQ exceptions and extra fields', () => {
  const other = sample('internal-hq-B')
  other.order.externalOrderId = 'other-private'
  other.evidence.clicks = [{ ...click, id: 'B-event', code: 'FUR002' }]
  other.evidence.basket.refunds = [refund]
  const dirty = sample('blocked-private')
  dirty.order.externalOrderId = 'dirty-private'
  dirty.order.total = 0
  const report = reconcileHq([...invites, { ...invites[0], member: 'B', code: 'FUR002' }],
    [sample('internal-hq-A'), dirty, other], cutoff)
  assert.equal(report.preview.totalTwd, 54)
  assert.equal(report.blocked.length, 1)
  Object.assign(report.preview.partners[0], { extra: 'sensitive' })
  const before = structuredClone(report)
  const access = { ...viewer, target: 'B', partner: 'B' }
  assert.deepEqual(memberEarnings(access, report, cutoff), expected)
  assert.deepEqual(memberEarnings({ ...viewer, subject: 'B' }, report, cutoff), { ...expected, estimateTwd: 26 })
  assert.deepEqual(memberEarnings({ ...viewer, subject: 'C' }, report, cutoff), { ...expected, estimateTwd: 0 })
  assert.deepEqual(report, before)
})

test('missing evidence, self, organic and uncertain ownership are indistinguishable from no counted reward', () => {
  const empty = memberEarnings(viewer, run(), cutoff)
  assert.deepEqual(empty, { ...expected, estimateTwd: 0 })
  const row = sample()
  for (const clicks of [null, [], [{ ...click, buyer: null }], [{ ...click, buyer: 'A' }]]) {
    row.evidence.clicks = clicks
    row.evidence.buyer = clicks?.[0]?.buyer ?? null
    assert.deepEqual(memberEarnings(viewer, run(row), cutoff), empty)
  }
  const unknown = sample()
  unknown.evidence.basket.refunds = null
  assert.deepEqual(memberEarnings(viewer, run(unknown), cutoff), empty)
  assert.deepEqual(memberEarnings(viewer, run(sample(), sample('competing')), cutoff), empty)
})

test('duplicate, blocked, inconsistent and unsafe member totals never reach the display', () => {
  type Result = ReturnType<typeof run>
  const edits: ((r: Result) => void)[] = [
    r => { r.preview.orders.push(r.preview.orders[0]) },
    r => {
      const row = r.preview.orders[0]
      assert.ok(row.detail)
      r.preview.orders.push({ ...row, partner: 'B' })
    },
    r => { r.preview.partners.push(r.preview.partners[0]) },
    r => { r.preview.partners.length = 0 },
    r => { r.preview.partners[0].totalTwd++ },
    r => { r.preview.orders[0].reason = 'WAIT' },
    r => { r.preview.orders[0].totalTwd = -1 },
    r => { r.preview.partners[0].totalTwd = Number.MAX_SAFE_INTEGER + 1 },
    r => { r.blocked.push({ hqOrder: 'A', reasons: ['HOLD_PAYMENT'] }) },
  ]
  for (const edit of edits) {
    const report = run(sample())
    edit(report)
    assert.equal(memberEarnings(viewer, report, cutoff), null)
  }
})

test('Taipei date switches at local midnight independent of runtime zone', () => {
  const midnight = Date.parse('2026-12-24T16:00:00Z')
  for (const now of [midnight - 1, midnight]) {
    const report = reconcileHq(invites, [sample()], now)
    assert.equal(memberEarnings(viewer, report, now)?.asOfTaipei, now === midnight ? '2026-12-25' : '2026-12-24')
  }
})

test('offline member demo matches HQ waiting, mature and late refund snapshots without accumulating them', () => {
  const html = readFileSync('docs/partners/FURMOSA-Earnings.html', 'utf8')
  const rows = [...html.matchAll(/data-day="([^"]+)" data-twd="(\d+)"/g)]
  const before = reconcileHq(invites, [sample()], cutoff - day)
  const mature = run(sample(), sample())
  const after = reconcileHq(invites, [lateRefund(), sample(), lateRefund()], cutoff + day)
  const scenarios = [before, mature, after].map(report => memberEarnings(viewer, report, cutoff + day))
  assert.deepEqual(scenarios, [
    { ...expected, asOfTaipei: '2026-12-23', estimateTwd: 0 }, expected,
    { ...expected, asOfTaipei: '2026-12-25', estimateTwd: 26 },
  ])
  assert.deepEqual(rows.map(([,asOfTaipei,amount]) =>
    ({ kind: 'ESTIMATE_ONLY', asOfTaipei, estimateTwd: Number(amount) })), scenarios)
  assert.doesNotMatch(html, /buyer-private|FUR001|external-1|localStorage|fetch\(|https?:\/\//)
})

test('30 synthetic viewers each see only their own reconciled amount despite retries', () => {
  const members = Array.from({ length: 30 }, (_, i) => ({
    member: 'member-' + i, code: 'DEMO' + String(i).padStart(2, '0'), from: 0, until: null,
  }))
  const rows = members.map(({ code }, i) => {
    const row = sample('hq-' + i)
    row.order.externalOrderId = 'external-' + i
    row.evidence.clicks = [{ ...click, code, id: 'touch-' + i }]
    row.evidence.basket.refunds = i % 2 ? [refund] : []
    return row
  })
  const report = reconcileHq(members, [...rows, ...rows.slice().reverse()], cutoff)
  assert.equal(report.preview.orders.length, 30)
  assert.equal(report.preview.totalTwd, 810)
  for (const [i, member] of members.entries()) {
    const result = memberEarnings({ ...viewer, subject: member.member }, report, cutoff)
    assert.deepEqual(result, { ...expected, estimateTwd: i % 2 ? 26 : 28 })
  }
})

test('same revision must bind each receipt time to the same parcel, independent of array order', () => {
  const other = sample()
  other.evidence.source = 'line'
  const [a,b] = other.evidence.parcels!
  other.evidence.parcels = [b,a]
  assert.deepEqual(run(sample(),other), run(sample()))
  other.evidence.parcels = [{ ...a, id: b.id }, { ...b, id: a.id }]
  for (const pair of [[sample(),other], [other,sample()]]) {
    const report = run(...pair)
    assert.equal(report.preview.totalTwd, 0)
    assert.deepEqual(report.blocked, [{ hqOrder: 'A', reasons: ['HOLD_MANIFEST'] }])
  }
})

test('incomplete refund parts hold only that order without aborting healthy member estimates', () => {
  const other = sample('B')
  other.order.externalOrderId = 'external-2'
  for (const missing of [undefined, null, [], [null]]) {
    const malformed = lateRefund()
    malformed.evidence.basket.refunds = [{ ...refund, parts: missing as unknown as typeof refund.parts }]
    const report = reconcileHq(invites, [sample(), malformed, other], cutoff + day)
    assert.equal(report.preview.orders[0].reason, 'HOLD_REFUND')
    assert.equal(memberEarnings({ scope: 'partners:read-own', subject: 'A', expiresAt: cutoff + 2 * day },
      report, cutoff + day)?.estimateTwd, 28)
  }
})

function fullRefund() {
  const x = lateRefund()
  x.evidence.sourceUpdatedAt = cutoff + 2 * day
  x.order.paymentStatus = 'refunded'
  x.evidence.basket.refunds = [refund, {
    id: 'balance', cents: 27700,
    parts: [{ lineId: 'a', cents: 12850 }, { lineId: 'b', cents: 14850 }],
  }]
  return x
}

test('verified merchandise reversal closes the original estimate exactly once, including a retry', () => {
  const now = cutoff + 2 * day
  const full = fullRefund()
  const report = reconcileHq(invites, [full, sample(), lateRefund(), full], now)
  assert.deepEqual(report.blocked, [])
  assert.equal(report.preview.orders.length, 1)
  const [order] = report.preview.orders
  assert.equal(order.partner, 'A')
  assert.equal(order.reason, 'TRIAL')
  assert.deepEqual(order.detail?.trial?.rows.map(line => line.reason), ['REFUNDED', 'REFUNDED'])
  assert.equal(order.totalTwd, 0)
  assert.equal(memberEarnings({ ...viewer, expiresAt: now + 1 }, report, now)?.estimateTwd, 0)
  assert.deepEqual(report, reconcileHq(invites, [sample(), lateRefund(), full], now))
})

test('a refund status alone, missing funds, malformed lines or a new price cannot clear a hold', () => {
  const now = cutoff + 3 * day
  const changes: ((row: HqInput) => void)[] = [
    r => { r.evidence.originalPaymentVerified = false },
    r => { r.evidence.basket.refunds = [refund, refund] },
    r => { r.evidence.basket.refunds = null },
    r => { r.evidence.basket.refunds = [{ id: 'bad', cents: 29700, parts: [{ lineId: 'b', cents: 29700 }] }] },
    r => { r.evidence.basket.refunds = [{ id: 'bad', cents: 29700, parts: [null as never] }] },
    r => { r.order.status = 'cancelled' },
  ]
  for (const change of changes) {
    const row = fullRefund()
    change(row)
    const result = reconcileHq(invites, [sample(), row], now)
    assert.equal(result.blocked.length, 1)
    assert.equal(result.preview.orders.length, 0)
  }
  const changed = fullRefund()
  changed.evidence.sourceUpdatedAt = now
  changed.order.paymentStatus = 'paid'
  changed.order.total += 50
  changed.order.subtotal += 50
  changed.evidence.basket.merchandisePaid! += 5000
  changed.order.items.forEach(i => { i.subtotal += 25 })
  changed.evidence.basket.lines.forEach(i => { i.gross! += 2500 })
  const result = reconcileHq(invites, [fullRefund(), sample(), changed], now)
  assert.deepEqual(result.blocked, [{ hqOrder: 'A', reasons: ['HOLD_REFUND_BASIS'] }])
})
