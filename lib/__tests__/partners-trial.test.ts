import test from 'node:test'
import assert from 'node:assert/strict'
import { simulatePartners, type TrialLine, type TrialOrder } from '../partners/trial.ts'

const day = 86400000
const order = Date.parse('2026-12-01T00:00:00+08:00')
const ref = { clickedAt: order - 7 * day, self: false }
const line: TrialLine = { id: 'a', category: 'own', paid: 14850, cost: 6500, fees: 946, refunds: [] }
const base: TrialOrder = { orderedAt: order, asOf: order + 16 * day, referral: ref,
  groupBuy: false, receipts: [order + day, order + 2 * day], lines: [line] }
const run = (o: Partial<TrialOrder>) => simulatePartners({ ...base, ...o })
const item = (l: Partial<TrialLine>) => run({ lines: [{ ...line, ...l }] }).rows[0]

test('Taipei exact boundaries, per-line floor and stable version', () => {
  assert.equal(run({}).totalTwd, 14)
  assert.equal(run({}).version, 'trial-1.1-7d-14d-1000bps')
  assert.equal(run({ referral: { ...ref, clickedAt: ref.clickedAt - 1 } }).blocked, 'EXPIRED')
  assert.equal(run({ referral: { ...ref, clickedAt: order + 1 } }).blocked, 'HOLD_TIME')
  assert.equal(run({ asOf: base.asOf - 1 }).blocked, 'WAIT')
})
test('unverified parcels never mature', () => {
  for (const receipts of [[], [order, null], [order - 1], [base.asOf + 1]])
    assert.equal(run({ receipts }).blocked, 'HOLD_RECEIPT')
})
test('organic, self, group and unresolved identity', () => {
  assert.equal(run({ referral: 'organic' }).blocked, 'ORGANIC')
  assert.equal(run({ referral: { ...ref, self: true } }).blocked, 'EXCLUDED')
  assert.equal(run({ groupBuy: true }).blocked, 'EXCLUDED')
  assert.equal(run({ groupBuy: null }).blocked, 'HOLD_IDENTITY')
  assert.equal(run({ referral: 'unknown' }).totalTwd, 0)
})
test('exclusions and unknown amounts fail closed', () => {
  for (const change of [{ cost: null }, { paid: 12.5 }, { fees: -1 }, { refunds: null }, { category: null }])
    assert.equal(item(change).reason, 'HOLD_DATA')
  assert.equal(item({ category: 'gift' }).twd, 0)
  assert.equal(item({ category: 'other' }).twd, 0)
  assert.equal(item({ cost: 13000 }).reason, 'LOW_MARGIN')
  assert.equal(run({ lines: [line, line] }).blocked, 'HOLD_LINES')
})
test('refund replay, missing id, conflicting id and excess', () => {
  const r = { id: 'r', cents: 1000 }
  assert.equal(item({ refunds: [r, r] }).twd, 13)
  assert.equal(item({ refunds: [r, { ...r, cents: 2000 }] }).reason, 'HOLD_REFUND')
  assert.equal(item({ refunds: [{ ...r, id: '' }] }).reason, 'HOLD_REFUND')
  assert.equal(item({ refunds: [{ ...r, cents: 14851 }] }).reason, 'HOLD_REFUND')
  assert.equal(item({ refunds: [{ ...r, cents: 14850 }] }).twd, 0)
  assert.equal(run({}).totalTwd, 14)
})
test('line order and duplicate event do not change totals', () => {
  const a = { id: '1', cents: 500 }, b = { id: '2', cents: 351 }
  const second = { ...line, id: 'b', refunds: [a, b] }
  const first = run({ lines: [line, second] })
  assert.equal(first.totalTwd, 27)
  assert.deepEqual(first, run({ lines: [{ ...second, refunds: [b, a, b] }, line] }))
})
