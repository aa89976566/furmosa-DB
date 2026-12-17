import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { replayIllustrations, type IllustrationEvent, type Service } from '../partners/illustration.ts'

const target = { tenant: 'demo', artist: 'artist-A', id: 'portrait' }
const owner = { tenant: 'demo', subject: target.artist, scope: 'artist', expiresAt: 100 } as const
const review = { ...owner, subject: 'reviewer', scope: 'review' } as const
const curate = { ...owner, subject: 'editor', scope: 'curate' } as const
const client = { ...owner, subject: 'client-A', scope: 'client' } as const
const service = { title: '兔兔小像', style: '色鉛筆', pet: '兔', priceTwd: 880, days: 7,
  sampleDigest: 'a'.repeat(64) }
const brief = { pet: '兔', budgetTwd: 880, maxDays: 7 }
const proof = { tenant: target.tenant, artist: target.artist, verifiedDigest: service.sampleDigest }
const submit = { ...target, action: 'submit', grant: owner, expected: null, at: 1, service, proof } as const
const run = (...events: IllustrationEvent[]) => replayIllustrations(events, 99)
function version(...events: IllustrationEvent[]) {
  const change = run(...events).history.at(-1)
  assert.ok(change?.kind === 'listing')
  return change.value.digest
}
const expected = version(submit)
const approve = { ...target, action: 'approve', at: 2, grant: review, expected } as const
const display = { ...target, action: 'display', at: 3, grant: curate, expected } as const
const live = [submit, approve, display]
const request = { ...target, action: 'request', grant: client, client: client.subject,
  requestId: 'ref', expected, at: 4, brief } as const
const accept = { ...request, action: 'accept', grant: owner, at: 6 } as const
const withdraw = { ...target, action: 'withdraw', grant: owner, at: 5, expected } as const
const edit = (patch: Partial<Service>) => ({ ...submit, expected, at: 5,
  service: { ...service, ...patch }, proof: { ...proof, verifiedDigest: patch.sampleDigest ?? service.sampleDigest } })

test('only curated listings fit inclusive pet, budget and turnaround filters', () => {
  assert.deepEqual(run(submit, approve).cards('demo'), [])
  assert.equal(run(submit, approve, request).decisions.at(-1), 'NOT_LISTED')
  assert.deepEqual(run(submit, { ...approve, action: 'reject' }, display).cards('demo'), [])
  const replay = run(...live)
  assert.deepEqual(replay.cards('demo', brief), [{ ...service, version: expected }])
  for (const patch of [{ pet: '貓' }, { budgetTwd: 879 }, { maxDays: 6 }]) {
    const b = { ...brief, ...patch }
    assert.deepEqual(replay.cards('demo', b), [])
    assert.equal(run(...live, { ...request, brief: b }).decisions.at(-1), 'NO_FIT')
  }
})

test('cross-tenant, expired grants, self-review and self-matching are refused', () => {
  for (const grant of [null, { ...owner, tenant: 'other' }, { ...owner, expiresAt: 1 },
    { ...owner, subject: 'other' }]) assert.equal(run({ ...submit, grant }).decisions[0], 'DENIED')
  for (const e of [approve, display]) {
    assert.equal(run(submit, { ...e, grant: { ...e.grant, subject: owner.subject } }).decisions.at(-1), 'DENIED')
  }
  assert.deepEqual(run(...live).cards('other'), [])
  assert.equal(run(...live, { ...request, client: owner.subject, grant: { ...client, subject: owner.subject } })
    .decisions.at(-1), 'DENIED')
  assert.equal(run(...live, request, { ...accept, grant: { ...owner, subject: 'other' } })
    .decisions.at(-1), 'DENIED')
})

test('missing sample evidence, malformed prices, days, briefs and clocks fail closed', () => {
  for (const p of [null, { ...proof, tenant: 'x' }, { ...proof, artist: 'x' }, { ...proof, verifiedDigest: 'x' }])
    assert.equal(run({ ...submit, proof: p }).decisions[0], 'UNVERIFIED_SAMPLE')
  for (const patch of [{ priceTwd: 0 }, { priceTwd: 0.1 }, { days: -1 }, { days: NaN },
    { priceTwd: 2 ** 53 }, { sampleDigest: 'url' }, { style: ' ' }])
    assert.equal(run({ ...submit, service: { ...service, ...patch } }).decisions[0], 'INVALID_SERVICE')
  for (const patch of [{ maxDays: 1.5 }, { budgetTwd: Infinity }, { pet: '' }])
    assert.equal(run(...live, { ...request, brief: { ...brief, ...patch } }).decisions.at(-1), 'INVALID_BRIEF')
  assert.throws(() => replayIllustrations([], NaN), RangeError)
  assert.deepEqual(replayIllustrations(live, 2).cards('demo'), [])
  assert.equal(run(...live, { ...request, at: 2 }).decisions.at(-1), 'INVALID_TIME')
})

test('retries, request conflicts, different IDs and duplicate confirmations cannot multiply matches', () => {
  const retry = { ...request, requestId: 'new' }
  const r = run(...live, request, request, { ...request, brief: { ...brief, maxDays: 8 } },
    retry, accept, accept, { ...retry, at: 7 })
  assert.deepEqual(r.decisions.slice(3), ['ACCEPTED','REPLAY','REQUEST_CONFLICT','DUPLICATE_REQUEST',
    'ACCEPTED','NO_PENDING_REQUEST','DUPLICATE_REQUEST'])
  assert.deepEqual(r.inquiries.map(q => q.state), ['matched'])
  assert.equal(r.history.length, 5)
})

test('cancel and decline close only the selected pending request', () => {
  const second = { ...request, client: 'client-B', grant: { ...client, subject: 'client-B' } }
  for (const end of [{ ...request, action: 'cancel' } as const, { ...accept, action: 'decline' } as const]) {
    const result = run(...live, request, second, { ...request, action: 'cancel', grant: second.grant },
      end, accept, { ...accept, client: second.client })
    assert.deepEqual(result.decisions.slice(-4), ['DENIED','ACCEPTED','NO_PENDING_REQUEST','ACCEPTED'])
    assert.deepEqual(result.inquiries.map(q => q.state), [end.action === 'cancel' ? 'cancelled' : 'declined','matched'])
  }
})

test('each changed field invalidates pending interest and requires a new decision', () => {
  for (const patch of [{ title: '兔子' }, { days: 8 }, { pet: '貓' }, { style: '粉彩' },
    { priceTwd: 980 }, { sampleDigest: 'b'.repeat(64) }]) {
    const change = edit(patch)
    const result = run(...live, request, change, accept, { ...approve, at: 7 })
    assert.deepEqual(result.decisions.slice(-3), ['ACCEPTED','STALE_VERSION','STALE_VERSION'])
    assert.deepEqual(result.cards('demo'), [])
    assert.equal(result.inquiries[0].state, 'invalidated')
    const next = version(...live, change)
    const relisted = run(...live, request, change, { ...approve, expected: next, at: 6 },
      { ...display, expected: next, at: 7 }, { ...accept, expected: next, at: 8 })
    assert.equal(relisted.decisions.at(-1), 'NO_PENDING_REQUEST')
    assert.deepEqual(relisted.cards('demo'), [{ ...service, ...patch, version: next }])
  }
})

test('withdrawal blocks a late acceptance, earlier matches retain original terms', () => {
  const r = run(...live, request, withdraw, accept, { ...display, at: 7 })
  assert.deepEqual(r.decisions.slice(-2), ['NOT_LISTED', 'WRONG_STAGE'])
  assert.deepEqual(r.cards('demo'), [])
  assert.equal(r.inquiries[0].state, 'invalidated')
  const saved = run(...live, request, accept, { ...edit({ priceTwd: 980 }), at: 7 })
  assert.equal(saved.inquiries[0].listing.service.priceTwd, 880)
  assert.equal(saved.inquiries[0].state, 'matched')
})

test('two reviewed copies cannot both display and withdrawal cannot reopen a duplicate', () => {
  const twin = { ...submit, id: 'copy', service: { ...service, title: '另一名稱', priceTwd: 900 } }
  const copy = { id: twin.id, expected: version(twin) }
  const r = run(submit, twin, approve, { ...approve, ...copy }, display, { ...display, ...copy },
    withdraw, { ...twin, at: 6 }, { ...twin, id: 'third', at: 7 }, { ...display, ...copy, at: 8 })
  assert.deepEqual(r.decisions.slice(-5), ['ALREADY_DISPLAYED','ACCEPTED','STALE_VERSION',
    'ALREADY_DISPLAYED','ALREADY_DISPLAYED'])
  assert.deepEqual(r.cards('demo'), [])
})

test('same local IDs across artists do not transfer decisions or inquiry consent', () => {
  const artist = 'artist-B'
  const other = { ...submit, artist, grant: { ...owner, subject: artist }, proof: { ...proof, artist } }
  const b = { artist, expected: version(other) }
  const r = run(submit, other, { ...approve, artist }, approve, { ...approve, ...b },
    display, { ...display, ...b }, request, { ...request, ...b }, { ...accept, ...b, grant: other.grant })
  assert.equal(r.decisions[2], 'STALE_VERSION')
  assert.deepEqual(r.decisions.slice(-2), ['REQUEST_CONFLICT','NO_PENDING_REQUEST'])
  assert.equal(r.inquiries[0].state, 'waiting')
})

test('public card is a copy, grants and private inputs never become public fields', () => {
  const input = { ...service, contact: 'private' }
  const r = run({ ...submit, service: input }, approve, display, request)
  input.title = 'changed'
  r.cards('demo')[0].priceTwd = 1
  assert.deepEqual(r.cards('demo'), [{ ...service, version: expected }])
  assert.ok(Object.isFrozen(r.inquiries[0].listing.service))
  assert.ok(Object.isFrozen(r.inquiries[0].brief))
  assert.deepEqual(r.history, run(...live, request).history)
})

test('demo terms match the reviewed versions and only fresh consent can match the new price', () => {
  const page = readFileSync('docs/partners/FURMOSA-Illustration.html', 'utf8')
  const terms = JSON.parse(page.match(/const service = (.+)/)![1])
  const priceTwd = Number(page.match(/const revised = (\d+)/)![1])
  assert.deepEqual({ ...terms, sampleDigest: service.sampleDigest }, service)
  assert.equal(priceTwd, 980)
  assert.doesNotMatch(page, /fetch\(|https?:\/\/|localStorage|innerHTML|<form/)
  const change = edit({ priceTwd })
  const next = version(...live, change)
  const ready = [...live, request, change, { ...approve, expected: next, at: 6 },
    { ...display, expected: next, at: 7 }]
  const fresh = { ...request, at: 8, expected: next, requestId: 'ref2',
    brief: { ...brief, budgetTwd: priceTwd } }
  assert.deepEqual(run(...ready).cards('demo', brief), [])
  assert.equal(run(...ready, { ...fresh, requestId: request.requestId }).decisions.at(-1), 'REQUEST_CONFLICT')
  const r = run(...ready, fresh, { ...accept, expected: next, requestId: fresh.requestId, at: 9 })
  assert.deepEqual(r.inquiries.map(q => [q.state, q.listing.service.priceTwd]),
    [['invalidated',880],['matched',980]])
})
