import test from 'node:test'
import assert from 'node:assert/strict'
import { replayTrials, type TrialSnapshot } from '../partners/replay.ts'

const day = 86400000
const orderedAt = Date.parse('2026-12-01T00:00:00+08:00')
const asOf = orderedAt + 17 * day
const invites = [
  { member: 'A', code: 'FUR001', from: 0, until: null },
  { member: 'B', code: 'FUR002', from: 0, until: null },
]
const click = { id: 'one', buyer: 'C', code: 'FUR001', at: orderedAt - day }
const later = { ...click, id: 'two', code: 'FUR002', at: orderedAt }
const base: TrialSnapshot = {
  source: 'line', hqOrder: 'HQ-1', orderedAt, buyer: 'C', clicks: [click],
  sourceUpdatedAt: orderedAt + 3 * day,
  basket: {
    receipts: [orderedAt + day, orderedAt + 3 * day], groupBuy: false,
    lines: [
      { id: 'chicken', gross: 16500, category: 'own', cost: 6500, fees: 500 },
      { id: 'beef', gross: 20000, category: 'own', cost: 5800, fees: 500 },
    ],
    discount: 3650, merchandisePaid: 32850, shippingSubsidy: 6000, refunds: [],
  },
}
const web: TrialSnapshot = { ...base, source: 'shopify', clicks: [later] }
const refund = { id: 'r', cents: 3000,
  parts: [{ lineId: 'chicken', cents: 1000 }, { lineId: 'beef', cents: 2000 }] }
const updated: TrialSnapshot = {
  ...web, sourceUpdatedAt: orderedAt + 5 * day, basket: { ...base.basket, refunds: [refund] },
}
const run = (...batches: TrialSnapshot[][]) => replayTrials(invites, batches, asOf)

test('late cross-channel click replaces attribution without double counting or changing prior output', () => {
  const before = run([base])
  const result = run([base], [web], [base, web])
  assert.deepEqual(result.partners, [{ partner: 'B', totalTwd: 32 }])
  assert.equal(result.orders.length, 1)
  assert.deepEqual(result, run([web, base]))
  assert.deepEqual(before.partners, [{ partner: 'A', totalTwd: 32 }])
  assert.equal(JSON.stringify(result).includes('FUR001'), false)
})

test('stale financial data cannot restore a partial refund, even when it brings a later click', () => {
  const pending = { ...updated, clicks: [click] }
  const result = run([pending], [web])
  assert.deepEqual(result.partners, [{ partner: 'B', totalTwd: 29 }])
  assert.equal(result.orders[0].sourceUpdatedAt, updated.sourceUpdatedAt)
  assert.deepEqual(result, run([web], [pending], [web]))
  assert.equal(result.orders[0].detail?.trial?.rows.length, 2)
})

test('reordered lines, parcels and duplicate refunds remain equivalent at the same revision', () => {
  const replay = { ...updated, basket: { ...updated.basket,
    lines: [...updated.basket.lines].reverse(), receipts: [...updated.basket.receipts].reverse(),
    refunds: [refund, { ...refund, parts: [...refund.parts].reverse() }] } }
  assert.deepEqual(run([updated]), run([replay], [updated]))
})

test('ambiguous revisions or source times hold only the affected order', () => {
  const other = { ...base, hqOrder: 'HQ-2' }
  const clash = { ...web, basket: { ...web.basket, shippingSubsidy: 0 } }
  const result = run([base, other], [clash])
  assert.equal(result.orders[0].reason, 'HOLD_SOURCE_CONFLICT')
  assert.equal(result.totalTwd, 32)
  assert.deepEqual(result, run([clash], [other,base]))
  for (const sourceUpdatedAt of [null, orderedAt - 1, asOf + 1]) {
    const bad = { ...web, sourceUpdatedAt }
    assert.equal(run([base], [bad]).orders[0].reason, 'HOLD_SOURCE_TIME')
    assert.deepEqual(run([base, bad, clash]), run([clash, base, bad]))
  }
})

test('refund disappearance, changed allocation or ID conflict holds the trial', () => {
  for (const refunds of [[], [{ ...refund, parts: [{ lineId: 'beef', cents: 3000 }] }],
    [{ ...refund, cents: 4000, parts: [{ lineId: 'beef', cents: 4000 }] }]]) {
    const next = { ...updated, sourceUpdatedAt: updated.sourceUpdatedAt! + 1,
      basket: { ...updated.basket, refunds } }
    const result = run([updated], [next])
    assert.equal(result.orders[0].reason, 'HOLD_REFUND_CONFLICT')
    assert.deepEqual(result.partners, [])
  }
  const unknown = { ...updated, basket: { ...updated.basket, refunds: null } }
  assert.equal(run([base],[unknown]).orders[0].reason, 'HOLD_REFUND')
})

test('missing history, contradictory identity, organic and self orders never earn', () => {
  assert.equal(run([base],[{ ...web, buyer: 'other' }]).orders[0].reason, 'ORDER_CONFLICT')
  assert.equal(run([base],[{ ...web, clicks: null }]).orders[0].reason, 'MISSING_HISTORY')
  const result = run([{ ...base, clicks: [] }, { ...web, hqOrder: 'HQ-2',
    buyer: 'B', clicks: [{ ...later, buyer: 'B' }] }])
  assert.deepEqual(result.orders.map(r => r.reason), ['ORGANIC', 'SELF'])
  assert.equal(result.totalTwd, 0)
})

test('re-evaluation uses explicit cutoff and leaves the input evidence unchanged', () => {
  const batches = [[structuredClone(base)], [structuredClone(updated)]]
  const before = JSON.stringify(batches)
  assert.equal(replayTrials(invites, batches, asOf - 1).orders[0].reason, 'WAIT')
  assert.equal(replayTrials(invites, batches, asOf).totalTwd, 29)
  assert.equal(JSON.stringify(batches), before)
  assert.throws(() => replayTrials(invites, batches, NaN), /cutoff/)
})

test('seed 1215: 1,000 batch partitions with 30 orders, late clicks, refunds and retries', () => {
  const history = Array.from({ length: 30 }, (_, i) => {
    const hqOrder = 'trial-' + i
    return [base, web, updated].map(row => ({ ...row, hqOrder }))
  }).flat()
  const expected = run(history)
  assert.equal(expected.orders.length, 30)
  assert.deepEqual(expected.partners, [{ partner: 'B', totalTwd: 30 * 29 }])
  let seed = 1215
  const pick = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  for (let i = 0; i < 1000; i++) {
    const batches = Array.from({ length: 1 + pick(10) }, (): TrialSnapshot[] => [])
    for (const row of history) {
      batches[pick(batches.length)].push(row)
      if (pick(3) === 0) batches[pick(batches.length)].push(row)
    }
    assert.deepEqual(run(...batches), expected)
  }
})
