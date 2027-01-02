import test from 'node:test'
import assert from 'node:assert/strict'
import { attributeOrders, shareUrl, type Observation } from '../partners/referral.ts'
import { simulatePartners } from '../partners/trial.ts'

const day = 86400000
const t = Date.parse('2026-12-15T00:00:00+08:00')
const a = { member: 'A', code: 'FUR001', from: 0, until: null }
const b = { ...a, member: 'B', code: 'FUR002' }
const invited = [a,b]
const hit = { id: 'hit', buyer: 'C', code: ' fur001 ', at: t - 7 * day }
const last = { ...hit, id: 'last', code: b.code, at: t }
const row: Observation = { hqOrder: 'order1', source: 'line', buyer: 'C', orderedAt: t, clicks: [hit] }
const decide = (patch: Partial<Observation>) => attributeOrders(invited, [{ ...row, ...patch }])[0]

test('30 invited members share existing product and article URLs without exposing buyer IDs', () => {
  const members = Array.from({ length: 30 }, (_, i) => ({ ...a, member: 'member-' + i, code: 'PARTNER' + i }))
  const links = members.map(m => shareUrl(members, m.member, '/products/chicken', t))
  assert.equal(new Set(links).size, 30)
  assert.ok(links.every(link => link?.startsWith('https://furmosa.com/products/chicken?ref=PARTNER')))
  assert.equal(shareUrl(invited, 'A', '/blogs/pet/food', t), 'https://furmosa.com/blogs/pet/food?ref=FUR001')
  for (const path of ['//bad.example', '/products/a?ref=bad', '/products/..', '/admin'])
    assert.equal(shareUrl(invited, 'A', path, t), null)
  assert.equal(shareUrl(invited, 'X', '/products/a', t), null)
})
test('ambiguous membership and revocation at checkout cannot earn', () => {
  assert.equal(attributeOrders([a, { ...b, code: ' fur001 ' }], [row])[0].reason, 'INVALID_DIRECTORY')
  assert.equal(attributeOrders([{ ...a, until: t }], [row])[0].partner, null)
  assert.equal(attributeOrders([{ ...a, from: hit.at + 1 }], [row])[0].partner, null)
})
test('seven days inclusive, future clicks never displace valid ones', () => {
  assert.equal(decide({ clicks: [hit, { ...last, at: t + 1 }] }).partner, 'A')
  assert.equal(decide({ clicks: [{ ...hit, at: hit.at - 1 }] }).partner, null)
  assert.equal(decide({ clicks: [] }).referral, 'organic')
  assert.equal(decide({ clicks: null }).referral, 'unknown')
})
test('same millisecond ambiguity and conflicting event replays hold', () => {
  assert.equal(decide({ clicks: [{ ...hit, at: t }, last] }).reason, 'TIED_CLICK')
  assert.equal(decide({ clicks: [hit, { ...last, id: hit.id }] }).reason, 'CLICK_CONFLICT')
  assert.equal(decide({ buyer: null }).reason, 'UNVERIFIED_BUYER')
  assert.equal(decide({ clicks: [{ ...hit, buyer: null }] }).partner, null)
})
test('one HQ order across channels, independent of replay and arrival order', () => {
  const web: Observation = { ...row, source: 'shopify', clicks: [last] }
  const results = attributeOrders(invited, [web,row,row])
  assert.deepEqual(results, attributeOrders(invited, [row,web]))
  assert.equal(results.length, 1)
  assert.equal(results[0].partner, 'B')
  assert.equal(attributeOrders(invited, [row,{ ...web, buyer: 'X' }])[0].reason, 'ORDER_CONFLICT')
  assert.throws(() => decide({ hqOrder: '' }), /canonical/)
})
test('trial accepts another eligible product but blocks self and unresolved identity', () => {
  const trial = (buyer: string | null) => simulatePartners({
    referral: decide({ buyer, clicks: [{ ...hit, buyer }] }).referral, orderedAt: t,
    receipts: [t + day], asOf: t + 15 * day, groupBuy: false,
    lines: [{ id: 'beef', paid: 20000, category: 'own', cost: 5800, fees: 600, refunds: [] }],
  })
  assert.equal(trial('C').totalTwd, 20)
  assert.equal(trial('A').blocked, 'EXCLUDED')
  assert.equal(trial(null).blocked, 'HOLD_IDENTITY')
})
