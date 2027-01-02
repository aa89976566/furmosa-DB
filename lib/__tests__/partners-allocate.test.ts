import test from 'node:test'
import assert from 'node:assert/strict'
import { simulateBasket, type BasketTrial } from '../partners/allocate.ts'

const day = 86400000
const orderedAt = Date.parse('2026-12-01T00:00:00+08:00')
const chicken = { id: 'a', gross: 16500, category: 'own', cost: 6500, fees: 500 } as const
const other = { ...chicken, id: 'b' }
const base: BasketTrial = {
  orderedAt, asOf: orderedAt + 17 * day, groupBuy: false,
  referral: { self: false, clickedAt: orderedAt - day }, receipts: [orderedAt + day],
  lines: [other, chicken], discount: 3301, merchandisePaid: 29699,
  shippingSubsidy: 6001, refunds: [],
}
const run = (patch: Partial<BasketTrial> = {}) => simulateBasket({ ...base, ...patch })
const refund = { id: 'r1', cents: 3000,
  parts: [{ lineId: 'b', cents: 1000 }, { lineId: 'a', cents: 2000 }] }

test('one-cent discount tie and post-discount shipping reconcile exactly', () => {
  const result = run()
  assert.deepEqual(result.allocations, [
    { id: 'a', discount: 1651, paid: 14849, shipping: 3000, refunded: 0 },
    { id: 'b', discount: 1650, paid: 14850, shipping: 3001, refunded: 0 },
  ])
  assert.equal(result.totalTwd, 28)
  assert.deepEqual(run({ lines: [chicken, other] }), result)
  assert.equal(result.version, 'basket-1-proportional')
})

test('multi-item partial refunds replay without moving shipping or changing history', () => {
  const before = run()
  const after = run({ refunds: [refund] })
  assert.equal(after.totalTwd, 25)
  assert.equal(after.allocations[0]?.refunded, 2000)
  assert.deepEqual(run({ refunds: [{ ...refund, parts: [...refund.parts].reverse() }, refund] }), after)
  assert.deepEqual(before, run())
  assert.equal(before.totalTwd, 28)
})

test('conflicting, unmatched, incomplete or excessive refunds stop the basket', () => {
  for (const refunds of [null, [{ ...refund, id: '' }], [{ ...refund, cents: 2999 }],
    [refund, { ...refund, parts: [{ lineId: 'a', cents: 3000 }] }],
    [{ ...refund, parts: [{ lineId: 'x', cents: 3000 }] }],
    [{ ...refund, parts: [{ lineId: 'a', cents: 1500 }, { lineId: 'a', cents: 1500 }] }],
    [refund, { id: 'r2', cents: 12850, parts: [{ lineId: 'a', cents: 12850 }] }]]) {
    assert.equal(run({ refunds }).reason, 'HOLD_REFUND')
    assert.equal(run({ refunds }).totalTwd, 0)
  }
})

test('unverified totals, duplicated lines and missing shipping weights cannot earn', () => {
  for (const patch of [{ shippingSubsidy: null }, { discount: null }, { merchandisePaid: 33000 },
    { discount: 33000, merchandisePaid: 0 }, { shippingSubsidy: 1.01 }])
    assert.equal(run(patch).reason, 'HOLD_AMOUNTS')
  assert.equal(run({ lines: [chicken, chicken] }).reason, 'HOLD_LINES')
  assert.equal(run({ referral: 'organic', refunds: null }).reason, 'ORGANIC')
  assert.equal(run({ receipts: [null] }).totalTwd, 0)
})

test('company subsidy affects margin but not the sales basis, including mixed baskets', () => {
  const mixed = run({ lines: [chicken, { ...other, category: 'other' }] })
  assert.equal(mixed.totalTwd, 14)
  assert.equal(mixed.trial?.rows[1].reason, 'INELIGIBLE')
  assert.equal(run({ shippingSubsidy: 15000 }).trial?.rows[0].reason, 'LOW_MARGIN')
  assert.equal(run({ lines: [other, { ...chicken, fees: null }] }).trial?.rows[0].reason, 'HOLD_DATA')
})

test('exact conservation for uneven and large baskets including zero-priced gifts', () => {
  for (const gross of [1, 333, 9999, 293847, 800000000003]) {
    const lines = [chicken, { ...other, gross }, { ...other, id: 'g', gross: 0, category: 'gift' as const }]
    const discount = Math.floor(gross / 3)
    const merchandisePaid = gross + chicken.gross - discount
    const shippingSubsidy = 12001
    const result = run({ lines, discount, merchandisePaid, shippingSubsidy })
    assert.equal(result.reason, null)
    for (const [field, expected] of [['discount', discount], ['shipping', shippingSubsidy],
      ['paid', merchandisePaid]] as const) {
      assert.equal(result.allocations.reduce((s, l) => s + l[field], 0), expected)
      assert.equal(result.allocations[2]?.[field], 0)
    }
    assert.ok(result.totalTwd <= Math.floor(merchandisePaid / 1000))
  }
})
