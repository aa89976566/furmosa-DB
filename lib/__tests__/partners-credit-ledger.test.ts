import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { previewCredit, type CreditEvent, type CreditSnapshot } from '../partners/credit-ledger.ts'

const t = Date.parse('2026-12-13T23:59:59.999+08:00')
const account = { tenant: 'shop-private', member: 'viewer-private' }
const access = { ...account, scope: 'credit:read-own', expiresAt: t + 5 } as const
const grant = {
  ...account, source: 'sandbox-credit', id: 'evt-1', ref: 'op-1', seq: 1, at: t,
  kind: 'grant', currency: 'TWD', cents: 10000,
} as const
const debit = { ...grant, id: 'evt-2', ref: 'op-2', seq: 2, at: t + 1, kind: 'redeem', cents: 6000 } as const
const part = {
  ...grant, id: 'evt-3', ref: 'op-3', seq: 3, at: t + 2, kind: 'restore', debitRef: debit.ref, cents: 2000,
} as const
const rest = { ...part, id: 'evt-4', ref: 'op-4', seq: 4, at: t + 3, cents: 4000 }
const full = [grant, debit, part, rest]
const snap = (events: readonly CreditEvent[], through = events.length): CreditSnapshot =>
  ({ ...account, events, through, asOf: t + 3 })
function run(events: readonly CreditEvent[], through = events.length) {
  const view = previewCredit(access, snap(events, through), t + 3)
  assert.ok(view)
  return view
}
function held(events: CreditEvent[], reason: string, through = events.length) {
  const view = run(events, through)
  assert.equal(view.status, 'HOLD')
  assert.equal(view.reason, reason)
  assert.equal(view.balanceCents, null)
  assert.deepEqual(view.movements, [])
}

test('credit is own-account only with fresh scope on each read and no identifiers in output', () => {
  for (const auth of [null, { ...access, tenant: 'other' }, { ...access, member: 'other' },
    { ...access, expiresAt: t + 3 }, { ...access, scope: 'partners:read-own' } as unknown as typeof access])
    assert.equal(previewCredit(auth, snap(full), t + 3), null)
  assert.doesNotMatch(JSON.stringify(run(full)), /private|op-|evt-|debitRef|tenant|member/)
  held([grant, { ...debit, member: 'other' }], 'INVALID_EVENT')
  held([grant, { ...debit, tenant: 'other' }], 'INVALID_EVENT')
})

test('verified empty history differs from stale, missing and future evidence', () => {
  assert.equal(run([]).balanceCents, 0)
  held([], 'HISTORY_GAP', 1)
  held([grant, part], 'HISTORY_GAP')
  held([grant, { ...debit, seq: 1 }], 'HISTORY_GAP')
  held([grant], 'HISTORY_GAP', 2)
  held([grant], 'INVALID_SNAPSHOT', NaN)
  held([grant, { ...debit, at: t - 1 }], 'TIME_CONFLICT')
  held([{ ...grant, at: t + 4 }], 'TIME_CONFLICT')
  assert.equal(previewCredit(access, snap(full), t + 2)?.status, 'HOLD')
})

test('credit replays signed cents across Taipei midnight, preserves old snapshot on recalculation', () => {
  const prior = run(Object.freeze([grant, debit]))
  const next = run(full)
  assert.equal(prior.balanceCents, 4000)
  assert.ok(Object.isFrozen(prior) && Object.isFrozen(prior.movements) && Object.isFrozen(prior.movements[0]))
  assert.deepEqual(next.movements.map(m => [m.day, m.deltaCents, m.balanceCents]), [
    ['2026-12-13', 10000, 10000], ['2026-12-14', -6000, 4000],
    ['2026-12-14', 2000, 6000], ['2026-12-14', 4000, 10000],
  ])
})

test('credit replay ignores identical deliveries in any arrival order, including partial restores', () => {
  const expected = run(full)
  let count = 0
  function visit(prefix: CreditEvent[], left: CreditEvent[]) {
    if (!left.length) {
      assert.deepEqual(run(prefix, 4), expected)
      count++
    }
    left.forEach((e, i) => visit([...prefix, e], left.filter((_, n) => n !== i)))
  }
  visit([], [...full, { ...part }, { ...grant }])
  assert.equal(count, 720)
})

test('credit conflicting IDs and reused business references cannot increase balance', () => {
  for (const edit of [{ cents: 1 }, { seq: 4 }, { at: t }, { debitRef: 'different' }, { ref: 'other' }]) {
    const rows = [...full, { ...part, ...edit }]
    held(rows, 'ID_CONFLICT', 4)
    held(rows.reverse(), 'ID_CONFLICT', 4)
  }
  held([grant, { ...grant, id: 'retry', seq: 2 }], 'REF_CONFLICT')
  held([grant, debit, part, { ...rest, ref: part.ref }], 'REF_CONFLICT')
})

test('credit never borrows from a later grant, even at the same timestamp', () => {
  held([{ ...debit, seq: 1 }, { ...grant, seq: 2, at: debit.at }], 'INSUFFICIENT')
  held([grant, { ...debit, cents: 10001 }], 'INSUFFICIENT')
  assert.equal(run([grant, { ...debit, cents: 10000 }]).balanceCents, 0)
})

test('credit cumulative restores are bounded per original debit to the cent', () => {
  held([grant, debit, { ...part, debitRef: grant.ref }], 'UNKNOWN_DEBIT')
  held([grant, debit, part, { ...rest, cents: 4001 }], 'EXCESS_RESTORE')
  const second = { ...debit, seq: 3, id: 'second', ref: 'second', cents: 1000 }
  held([grant, debit, second, { ...rest, debitRef: second.ref, cents: 1001 }], 'EXCESS_RESTORE')
  assert.equal(run([grant, debit, part, { ...rest, cents: 3999 }]).balanceCents, 9999)
})

test('credit refuses estimates, matches, unrecognized sources, currencies and mixed payloads', () => {
  for (const edit of [{ kind: 'ESTIMATE_ONLY' }, { source: 'author-split' }, { source: 'match' },
    { currency: 'EUR' }, { estimateTwd: 28 }, { debitRef: 'unexpected' }, { ref: '' }, { id: ' ' }, { id: null }])
    held([{ ...grant, ...edit } as unknown as CreditEvent], 'INVALID_EVENT')
  held([grant, debit, { ...part, debitRef: '' }], 'INVALID_EVENT')
})

test('credit rejects fractional and unsafe cents including intermediate overflow', () => {
  for (const cents of [0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
    held([{ ...grant, cents }], 'INVALID_EVENT')
  const max = { ...grant, cents: Number.MAX_SAFE_INTEGER }
  assert.equal(run([max, { ...debit, cents: 1 }]).balanceCents, Number.MAX_SAFE_INTEGER - 1)
  held([max, { ...grant, id: 'more', ref: 'extra', seq: 2, cents: 1 }], 'OVERFLOW')
})

test('offline credit scenarios match the independent replay and omit private keys', () => {
  const page = readFileSync('docs/partners/FURMOSA-Credit.html', 'utf8')
  const cases = [run([grant, debit]), run([grant, debit, part, part], 3), run(full),
    run([grant, debit, part, { ...rest, cents: 4001 }]), run([grant, { ...debit, cents: 10001 }])]
  assert.deepEqual([...page.matchAll(/data-case="([^"]+)"/g)].map(m => m[1]), cases.map(v =>
    v.status === 'HOLD' ? v.reason : v.movements.map(m => [m.day, m.kind, m.deltaCents, m.balanceCents].join(',')).join('|')))
  assert.doesNotMatch(page, /fetch\(|https?:\/\/|innerHTML|localStorage|<form|private|evt-|op-\d/)
})
