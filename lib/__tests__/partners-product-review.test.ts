import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { previewDraft, type DraftSandbox, type DraftEvidence } from '../partners/draft-preview.ts'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { approvedShare, currentShareMatches, reviewDigest } from '../partners/catalog.ts'
import { replayProducts, type ProductDraft, type ProductEvent } from '../partners/product-review.ts'

const t = Date.parse('2026-12-15T10:00:00+08:00')
const draft: ProductDraft = {
  title: '慢慢散步袋', priceTwd: 390, path: '/products/慢慢散步袋', imageDigest: 'a'.repeat(64),
}
const target = { tenant: 'shop-a', id: 'item-1' }
const vendor = { tenant: 'shop-a', subject: 'vendor-a', scope: 'submit', expiresAt: t + 100 } as const
const reviewer = { ...vendor, subject: 'reviewer', scope: 'review' } as const
const curator = { ...vendor, subject: 'curator', scope: 'curate' } as const
const submit: ProductEvent = { ...target, action: 'submit', expected: null, draft, grant: vendor, at: t }
const run = (...events: ProductEvent[]) => replayProducts(events, t + 50)
const v1 = run(submit).history[0].digest
const approve: ProductEvent = { ...target, action: 'approve', expected: v1, grant: reviewer, at: t + 1 }
const display: ProductEvent = { ...target, action: 'display', expected: v1, grant: curator, at: t + 2 }
const live: ProductEvent[] = [submit, approve, display]
const withdraw: ProductEvent = { ...display, action: 'withdraw', at: t + 3 }
const catalog = (events: ProductEvent[]) => ({
  records: run(...events).records, owner: 'owner',
  invites: [{ member: 'member', code: 'FUR001', from: 0, until: null }],
})
const product = { ...target, kind: 'product' as const }
const link = (events: ProductEvent[]) => approvedShare(catalog(events), product, 'member', t + 50).url

test('only a current approved version prepares a private draft for its own tenant', () => {
  const pending = run(submit)
  assert.deepEqual(pending.prepareDraft(target, v1, curator), { code: 'WRONG_STAGE' })
  const reviewed = run(submit, approve)
  const accepted = { code: 'READY', status: 'DRAFT', approvalDigest: v1, revision: 1, draft }
  assert.deepEqual(reviewed.prepareDraft(target, v1, curator), accepted)
  assert.deepEqual(reviewed.prepareDraft(target, v1, curator), accepted)
  assert.deepEqual(reviewed.showcase(target.tenant), [])
  assert.equal(reviewed.records[0].publication, null)
  for (const grant of [vendor, reviewer, null, { ...curator, tenant: 'shop-b' },
    { ...curator, expiresAt: t + 50 }]) {
    assert.deepEqual(reviewed.prepareDraft(target, v1, grant), { code: 'DENIED' })
  }
  assert.deepEqual(reviewed.prepareDraft({ ...target, tenant: 'shop-b' }, v1,
    { ...curator, tenant: 'shop-b' }), { code: 'STALE_VERSION' })
  const otherTarget = { ...target, tenant: 'shop-b' }
  const otherSubmit: ProductEvent = { ...submit, ...otherTarget, grant: { ...vendor, tenant: 'shop-b' } }
  const otherVersion = run(otherSubmit).history[0].digest
  const both = run(submit, otherSubmit, approve, {
    ...approve, ...otherTarget, grant: { ...reviewer, tenant: 'shop-b' }, expected: otherVersion,
  })
  assert.deepEqual(both.prepareDraft(target, otherVersion, curator), { code: 'STALE_VERSION' })
  assert.deepEqual(both.prepareDraft(otherTarget, v1, { ...curator, tenant: 'shop-b' }), { code: 'STALE_VERSION' })
  assert.deepEqual(both.prepareDraft(target, v1, curator), accepted)
  assert.deepEqual(run(...live).prepareDraft(target, v1, curator), { code: 'WRONG_STAGE' })
  assert.deepEqual(run(...live, withdraw).prepareDraft(target, v1, curator), { code: 'WRONG_STAGE' })
  const returned: ProductEvent = { ...approve, action: 'reject' }
  assert.deepEqual(run(submit, returned).prepareDraft(target, v1, curator), { code: 'WRONG_STAGE' })
})

test('draft preparation cannot reuse a catalog approval after a change to price or image', () => {
  for (const changed of [{ ...draft, priceTwd: draft.priceTwd + 20 },
    { ...draft, imageDigest: (draft.imageDigest[0] === 'f' ? 'a' : 'f').repeat(64) }]) {
    const revision: ProductEvent = { ...submit, draft: changed, expected: v1, at: t + 2 }
    const updated = run(submit, approve, revision)
    const v2 = updated.history[2].digest
    assert.deepEqual(updated.prepareDraft(target, v1, curator), { code: 'STALE_VERSION' })
    assert.deepEqual(updated.prepareDraft(target, v2, curator), { code: 'WRONG_STAGE' })
    const approvedAgain = run(submit, approve, revision, { ...approve, expected: v2, at: t + 3 })
    assert.deepEqual(approvedAgain.prepareDraft(target, v1, curator), { code: 'STALE_VERSION' })
    assert.deepEqual(approvedAgain.prepareDraft(target, v2, curator), {
      code: 'READY', status: 'DRAFT', approvalDigest: v2, revision: 2, draft: changed,
    })
  }
})

test('only an explicitly displayed approved version reaches the showcase and share preview', () => {
  for (const events of [[submit], [submit, approve], [submit, display]]) {
    assert.deepEqual(run(...events).showcase(target.tenant), [])
    assert.equal(link(events), null)
  }
  const r = run(...live)
  assert.deepEqual(r.decisions, ['ACCEPTED', 'ACCEPTED', 'ACCEPTED'])
  assert.deepEqual(r.history.map(h => h.stage), ['pending', 'approved', 'displayed'])
  assert.equal(r.records[0].publication?.digest, v1)
  assert.equal(reviewDigest(r.records[0]), v1)
  assert.deepEqual(r.showcase(target.tenant), [draft])
  assert.deepEqual(r.showcase('shop-b'), [])
  assert.ok(link(live))
})

test('submit copies the reviewed fields, ignores extra claims and freezes historical records', () => {
  const input = { ...draft, tenant: 'shop-b', approval: true, cost: 1, reviewer: 'private' }
  const r = run({ ...submit, draft: input }, approve, display)
  input.title = 'changed'
  r.showcase(target.tenant)[0].priceTwd = 1
  assert.deepEqual(r.showcase(target.tenant), [draft])
  assert.equal(r.history[0].record.approval, null)
  assert.equal(r.history[1].record.publication, null)
  assert.ok(Object.isFrozen(r.history) && Object.isFrozen(r.records[0]))
  assert.ok(Object.isFrozen(r.records[0].approval) && Object.isFrozen(r.records[0].publication))
  assert.doesNotMatch(JSON.stringify(r.showcase(target.tenant)), /private|shop-a|vendor|reviewer|cost/)
})

test('price, title or image changes hide v1 immediately, reject stale decisions and require fresh review', () => {
  const original = link(live)!
  for (const patch of [{ priceTwd: 410 }, { title: '散步袋二代' }, { imageDigest: 'b'.repeat(64) }]) {
    const next = { ...draft, ...patch }
    const edit: ProductEvent = { ...submit, draft: next, expected: v1, at: t + 3 }
    const events: ProductEvent[] = [...live, edit]
    const pending = run(...events)
    const v2 = pending.history[3].digest
    assert.notEqual(v1, v2)
    assert.equal(pending.records[0].revision, 2)
    assert.equal(pending.records[0].approval, null)
    assert.equal(pending.records[0].publication, null)
    assert.deepEqual(pending.showcase(target.tenant), [])
    assert.equal(link(events), null)
    const stale = run(...events, { ...approve, at: t + 4 }, { ...display, at: t + 5 }, edit)
    assert.deepEqual(stale.decisions.slice(-3), ['STALE_VERSION','STALE_VERSION','STALE_VERSION'])
    const reviewed: ProductEvent[] = [...events, { ...approve, expected: v2, at: t + 4 }]
    assert.equal(link(reviewed), null)
    const relisted: ProductEvent[] = [...reviewed, { ...display, expected: v2, at: t + 5 }]
    assert.deepEqual(run(...relisted).showcase(target.tenant), [next])
    assert.equal(currentShareMatches(catalog(relisted), product, 'member', t + 9, original), false)
    assert.ok(link(relisted))
    assert.equal(run(...relisted).history[2].record.publication?.digest, v1)
  }
})

test('tenant, role and principal checks run on every action including rejection and withdrawal', () => {
  const events: ProductEvent[] = [...live, withdraw]
  events.forEach((event, i) => {
    const prefix = events.slice(0, i)
    for (const grant of [null, { ...event.grant!, tenant: 'shop-b' }, { ...event.grant!, subject: ' ' },
      { ...event.grant!, expiresAt: event.at }, i === 0 ? curator : vendor]) {
      const result = run(...prefix, { ...event, grant })
      assert.equal(result.decisions.at(-1), 'DENIED')
      assert.deepEqual(result.history, run(...prefix).history)
    }
  })
  for (const action of ['approve', 'reject'] as const) {
    const self: ProductEvent = { ...approve, action, grant: { ...reviewer, subject: vendor.subject } }
    assert.equal(run(submit, self).decisions[1], 'SELF_REVIEW')
  }
  const other = { ...submit, tenant: 'shop-b', grant: { ...vendor, tenant: 'shop-b', subject: 'b' } }
  assert.equal(run(submit, other, { ...approve, tenant: 'shop-b',
    grant: { ...reviewer, tenant: 'shop-b' } }).decisions[2], 'STALE_VERSION')
})

test('a rejected version cannot be approved by retry, but a corrected resubmission can', () => {
  const reject = { ...approve, action: 'reject' as const }
  const edit: ProductEvent = { ...submit, expected: v1, draft: { ...draft, priceTwd: 380 }, at: t + 3 }
  const r = run(submit, reject, approve, display, edit)
  assert.deepEqual(r.decisions.slice(2), ['WRONG_STAGE', 'WRONG_STAGE', 'ACCEPTED'])
  assert.deepEqual(r.history.map(h => h.stage), ['pending', 'rejected', 'pending'])
  const expected = r.history[2].digest
  assert.ok(link([submit, reject, edit, { ...approve, expected, at: t + 4 }, { ...display, expected, at: t + 5 }]))
})

test('retries and withdrawal cannot publish twice, including under another local ID', () => {
  const r = run(...live, display, withdraw, { ...display, at: t + 4 },
    { ...submit, at: t + 5, expected: v1 },
    { ...submit, at: t + 6, id: 'copy', draft: { ...draft, path: '/products/copy' } })
  assert.deepEqual(r.decisions.slice(3), ['WRONG_STAGE','ACCEPTED','WRONG_STAGE','UNCHANGED','ALREADY_DISPLAYED'])
  assert.equal(r.history.filter(h => h.stage === 'displayed').length, 1)
  assert.deepEqual(r.showcase(target.tenant), [])
  assert.equal(link([...live, withdraw]), null)
})

test('two pre-approved copies and two shops with the same path cannot create duplicate cards', () => {
  for (const same of [true, false]) {
    const tenant = same ? target.tenant : 'shop-b'
    const second = { tenant, id: 'second' }
    const twin = { ...submit, ...second, grant: { ...vendor, tenant },
      draft: same ? { ...draft, path: '/products/other' } : { ...draft, title: '另一款' } }
    const expected = run(twin).history[0].digest
    const r = run(submit, twin, approve, { ...approve, ...second, grant: { ...reviewer, tenant }, expected },
      display, { ...display, ...second, grant: { ...curator, tenant }, expected })
    assert.equal(r.decisions.at(-1), same ? 'ALREADY_DISPLAYED' : 'PATH_CONFLICT')
    assert.deepEqual(r.showcase(target.tenant), [draft])
    assert.deepEqual(r.showcase('shop-b'), [])
  }
})

test('invalid product payloads, future events, backdating and invalid cutoffs fail closed', () => {
  for (const patch of [{ path: '/blogs/official' }, { path: '/products/x?ref=abc' },
    { priceTwd: 1.5 }, { priceTwd: 0 }, { priceTwd: NaN }, { title: ' ' }, { imageDigest: 'url' }]) {
    assert.equal(run({ ...submit, draft: { ...draft, ...patch } }).decisions[0], 'INVALID_DRAFT')
  }
  assert.deepEqual(replayProducts(live, t).decisions, ['ACCEPTED','INVALID_TIME','INVALID_TIME'])
  assert.equal(run(...live, { ...withdraw, at: t }).decisions.at(-1), 'INVALID_TIME')
  assert.throws(() => replayProducts([], NaN), /cutoff/)
})

test('all eight offline demo steps match the merchant state and storefront projection', () => {
  const page = readFileSync('docs/partners/FURMOSA-Showcase.html', 'utf8')
  const steps = [...page.matchAll(/data-step="([^"]+)"/g)].map(m => m[1])
  const edit: ProductEvent = { ...submit, draft: { ...draft, priceTwd: 410 }, expected: v1, at: t + 3 }
  const expected = run(...live, edit).history[3].digest
  const events: ProductEvent[] = [...live, edit, { ...approve, expected, at: t + 4 },
    { ...display, expected, at: t + 5 }, { ...withdraw, expected, at: t + 6 },
    { ...display, expected, at: t + 7 }]
  const states = events.map((_, i) => {
    const result = run(...events.slice(0, i + 1))
    assert.equal(result.decisions.at(-1), i === 7 ? 'WRONG_STAGE' : 'ACCEPTED')
    const { stage, record } = result.history.at(-1)!
    const cards = result.showcase(target.tenant)
    const { priceTwd } = JSON.parse(record.content)
    if (cards.length) assert.deepEqual(cards, [{ ...draft, priceTwd }])
    return [stage, record.revision, priceTwd, cards.length].join(',')
  })
  assert.deepEqual(steps, states)
  assert.doesNotMatch(page, /fetch\(|https?:\/\/|localStorage|vendor-a|shop-a/)
})

test('staff review shows simulated draft outcomes separately from approval without a write action', async () => {
  const page = readFileSync('docs/partners/FURMOSA-Staff-Review.html', 'utf8')
  const fixtures = page.match(/<script type="application\/json" id="review-fixtures">([\s\S]+?)<\/script>/)
  assert.ok(fixtures)

  const bag: ProductEvent = { ...submit, id: 'walk-bag' }
  const original = run(bag).history[0].digest
  const mat: ProductEvent = { ...submit, id: 'sniff-mat', at: t + 3,
    draft: { ...draft, title: '嗅聞找找墊', path: '/products/嗅聞找找墊', priceTwd: 280 } }
  const bowl: ProductEvent = { ...submit, id: 'slow-bowl', at: t + 5,
    draft: { ...draft, title: '慢食碗', path: '/products/慢食碗', priceTwd: 350 } }
  const pouch: ProductEvent = { ...submit, id: 'waste-pouch', at: t + 7,
    draft: { ...draft, title: '散步拾便包', path: '/products/散步拾便包', priceTwd: 190 } }
  const events: ProductEvent[] = [
    bag,
    { ...approve, id: bag.id, expected: original },
    { ...bag, at: t + 2, expected: original, draft: { ...draft, priceTwd: 410 } },
    ...[mat, bowl, pouch].flatMap(item => [
      item,
      { ...approve, id: item.id, at: item.at + 1, expected: run(item).history[0].digest },
    ]),
  ]
  const replayed = run(...events)
  assert.deepEqual(replayed.decisions, events.map(() => 'ACCEPTED'))
  assert.deepEqual(replayed.showcase(target.tenant), [])
  const rows = await Promise.all(replayed.records.map(async record => {
    const history = replayed.history.filter(entry => entry.record.id === record.id)
    const current = history.at(-1)!
    const prior = history.filter(entry => entry.stage === 'approved' && entry.record.revision < record.revision).at(-1)
    const { title, priceTwd } = JSON.parse(record.content)
    const remote = sandbox()
    remote.io.current = () => ({ events, asOf: t + 50, grant: curator })
    if (record.id === mat.id) remote.io.lookup = async () => []
    if (record.id === pouch.id) {
      const save = remote.io.create
      remote.io.create = async copy => { await save(copy); await save(copy) }
    }
    const result = await previewDraft(remote.io, record, current.digest)
    return { id: record.id, merchant: '測試店家 A', title, stage: current.stage,
      revision: record.revision, priceTwd, approvedRevision: prior?.record.revision ?? null,
      approvedPriceTwd: prior ? JSON.parse(prior.record.content).priceTwd : null,
      draftState: result.code, ...(result.code === 'VERIFIED'
        ? { checkedAt: result.checkedAt, checkedRevision: result.checkedRevision } : {}) }
  }))
  assert.deepEqual(rows.map(row => row.draftState), ['WRONG_STAGE', 'PENDING', 'VERIFIED', 'CONFLICT'])
  assert.deepEqual(JSON.parse(fixtures[1]), rows)
  assert.doesNotMatch(page, /fetch\(|https?:\/\/|localStorage|XMLHttpRequest|<form|vendor-a|shop-a/)
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(page, { runScripts: 'outside-only' })
  try {
    const doc: Document = dom.window.document
    const byId = (id: string) => doc.getElementById(id)!
    dom.window.eval(doc.querySelector('script:not([type])')!.textContent!)
    const labels = ['等待審核', '待確認', '已確認未公開', '需人工核對']
    const buttons = [...doc.querySelectorAll<HTMLButtonElement>('#submissions button')]
    assert.equal(buttons.length, labels.length)
    for (const [index, label] of labels.entries()) {
      assert.match(buttons[index].textContent!, new RegExp(label))
      buttons[index].click()
      assert.equal(byId('draft-status').textContent, label)
      assert.equal(byId('review-note').textContent!.includes('2026/12/15 10:00:00'), index === 2)
      assert.equal(buttons[index].textContent!.includes('2026/12/15 10:00:00'), index === 2)
      assert.equal(byId('status').textContent, index === 0 ? '待審' : '已核准')
      assert.deepEqual([...byId('detail').querySelectorAll('button, a, form')].map(e => e.id), ['back'])
      assert.doesNotMatch(byId('detail').textContent!, /\bd1\b|shop-a/)
      byId('back').click()
      assert.equal(doc.activeElement, buttons[index])
    }
    doc.querySelector<HTMLButtonElement>('.filters button[data-stage="approved"]')!.click()
    assert.equal(doc.querySelectorAll('#submissions button').length, 3)
  } finally { dom.window.close() }
})

function sandbox() {
  const claimed = new Set<string>()
  const rows: DraftEvidence[] = []
  const events: ProductEvent[] = [submit, approve]
  const io: DraftSandbox = {
    current: () => ({ events, asOf: t + 50, grant: curator }),
    async reserve(key) {
      if (claimed.has(key)) return false
      claimed.add(key)
      return true
    },
    async visibility(probe) {
      return ['test-store', 'test-catalog'].map(channel => ({ ...probe, channel, published: false, scheduled: false }))
    },
    async bind(key, ref) { return key === rows[0].key && ref === 'd1' },
    async lookup(key) { return rows.filter(row => row.key === key) },
    async create(copy) { rows.push({ ...copy, ref: 'd1' }) },
  }
  return { io, rows, events, attempt: () => previewDraft(io, target, v1) }
}

test('lost response binds only exact DRAFT readback, never creates again', async () => {
  const { io, rows, attempt } = sandbox()
  const save = io.create
  io.create = async copy => { await save(copy); throw Error('lost') }
  assert.deepEqual(await attempt(), { code: 'VERIFIED', ref: 'd1', checkedAt: t + 50, checkedRevision: 1 })
  assert.deepEqual(await attempt(), { code: 'VERIFIED', ref: 'd1', checkedAt: t + 50, checkedRevision: 1 })
  assert.equal(rows.length, 1)
  const [original] = rows
  for (const bad of [{ status: 'ACTIVE' }, { key: 'other' }, { revision: 2 },
    { approvalDigest: 'other' }, { draft: { ...draft, priceTwd: 410 } }, { ref: ' ' }]) {
    io.lookup = async () => [{ ...original, ...bad }]
    assert.deepEqual(await attempt(), { code: 'CONFLICT' })
  }
  io.lookup = async () => [original, original]
  assert.deepEqual(await attempt(), { code: 'CONFLICT' })
  io.lookup = async () => []
  assert.deepEqual(await attempt(), { code: 'PENDING' })
  assert.equal(rows.length, 1)
})

test('authority and price are checked again across async boundaries', async () => {
  const { io, rows, events, attempt } = sandbox()
  io.lookup = async () => {
    events.push({ ...submit, draft: { ...draft, priceTwd: 410 }, expected: v1, at: t + 2 })
    return []
  }
  assert.deepEqual(await attempt(), { code: 'STALE_VERSION' })
  assert.equal(rows.length, 0)
  const second = sandbox()
  const save = second.io.create
  second.io.create = async copy => {
    await save(copy)
    second.io.current = () => ({ events: second.events, asOf: t + 100, grant: curator })
  }
  assert.deepEqual(await second.attempt(), { code: 'DENIED' })
  assert.deepEqual(await second.attempt(), { code: 'DENIED' })
  assert.equal(second.rows.length, 1)
})

test('PGlite reservations survive races, timeout and restart before delayed readback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'partners-draft-'))
  let db = new PGlite(dir)
  try {
    await db.exec(`
      create table reservation (k text primary key, checked_at bigint not null);
      create table binding (k text primary key references reservation(k), ref text unique not null);
    `)
    const { io, rows, attempt } = sandbox()
    io.reserve = async (key, at) => (await db.query(
      'insert into reservation values ($1,$2) on conflict do nothing returning k', [key, at]
    )).rows.length === 1
    io.bind = async (key, ref) => {
      await db.query('insert into binding values ($1,$2) on conflict do nothing', [key, ref])
      return (await db.query('select 1 from binding where k=$1 and ref=$2', [key, ref])).rows.length === 1
    }
    const save = io.create
    io.create = async copy => { await save(copy); throw Error('timeout') }
    const lookup = io.lookup
    io.lookup = async () => []
    assert.deepEqual(await Promise.all([attempt(), attempt()]), [{ code: 'PENDING' }, { code: 'PENDING' }])
    await db.close()
    db = new PGlite(dir)
    const tomorrow = t + 86_400_000
    io.current = () => ({ events: [submit, approve], asOf: tomorrow, grant: { ...curator, expiresAt: tomorrow + 1 } })
    assert.deepEqual(await attempt(), { code: 'PENDING' })
    assert.equal(rows.length, 1)
    io.lookup = lookup
    assert.deepEqual(await attempt(), { code: 'VERIFIED', ref: 'd1', checkedAt: tomorrow, checkedRevision: 1 })
    rows[0].ref = 'replaced'
    assert.deepEqual(await attempt(), { code: 'CONFLICT' })
    assert.deepEqual((await db.query('select ref from binding')).rows, [{ ref: 'd1' }])
    assert.equal(rows.length, 1)
  } finally {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('same item in another tenant cannot adopt a foreign receipt', async () => {
  const { io, rows, attempt } = sandbox()
  assert.deepEqual(await attempt(), { code: 'VERIFIED', ref: 'd1', checkedAt: t + 50, checkedRevision: 1 })
  const other = { ...target, tenant: 'shop-b' }
  const offered = { ...submit, ...other, grant: { ...vendor, tenant: other.tenant } }
  const digest = run(offered).history[0].digest
  const reviewed = { ...approve, ...other, expected: digest, grant: { ...reviewer, tenant: other.tenant } }
  assert.deepEqual(await previewDraft(io, other, digest), { code: 'DENIED' })
  io.current = () => ({ events: [offered, reviewed], asOf: t + 50, grant: { ...curator, tenant: other.tenant } })
  io.lookup = async () => rows
  assert.deepEqual(await previewDraft(io, other, digest), { code: 'CONFLICT' })
  assert.equal(rows.length, 1)
})

test('private draft requires complete same-probe channel evidence before binding', async () => {
  const { io, rows, attempt } = sandbox()
  const read = io.visibility
  let binds = 0
  io.bind = async () => { binds++; return true }
  type Observations = Awaited<ReturnType<typeof read>>
  const incomplete: ((rows: Observations) => Observations)[] = [
    () => [], ([a]) => [a], ([a]) => [a, a],
    ([a, b]) => [a, b, b],
    ...[{ key: 'other-tenant-or-revision' }, { ref: 'other' }, { batch: 'previous' },
      { checkedAt: t }, { channel: 'unknown' }, { scheduled: null }, { published: null }]
      .map(change => ([a, b]: Observations) => [a, { ...b, ...change }]),
  ]
  for (const change of incomplete) {
    io.visibility = async probe => change(await read(probe))
    assert.deepEqual(await attempt(), { code: 'PENDING' })
  }
  for (const flag of [{ published: true }, { scheduled: true }]) {
    io.visibility = async probe => {
      const [a] = await read(probe)
      return [a, { ...a, ...flag }]
    }
    assert.deepEqual(await attempt(), { code: 'CONFLICT' })
  }
  io.visibility = async () => { throw Error('unavailable') }
  assert.deepEqual(await attempt(), { code: 'PENDING' })
  assert.equal(binds, 0)
  io.visibility = async probe => [...await read(probe)].reverse()
  assert.deepEqual(await attempt(), { code: 'VERIFIED', ref: 'd1', checkedAt: t + 50, checkedRevision: 1 })
  io.visibility = async () => []
  assert.deepEqual(await attempt(), { code: 'PENDING' })
  assert.equal(binds, 1)
  assert.equal(rows.length, 1)
})

test('authority expiring during channel verification prevents binding', async () => {
  const { io, events, attempt } = sandbox()
  const read = io.visibility
  let called = false
  io.bind = async () => { called = true; return true }
  io.visibility = async probe => {
    io.current = () => ({ events, asOf: curator.expiresAt, grant: curator })
    return read(probe)
  }
  assert.deepEqual(await attempt(), { code: 'DENIED' })
  assert.equal(called, false)
})

test('staff preview never substitutes the browser clock for missing verification time', () => {
  const page = readFileSync('docs/partners/FURMOSA-Staff-Review.html', 'utf8')
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  const dom = new JSDOM(page.replace(/,"checkedAt":\d+/g, ''), { runScripts: 'outside-only' })
  try {
    const doc: Document = dom.window.document
    dom.window.eval(doc.querySelector('script:not([type])')!.textContent!)
    const bowl = doc.querySelectorAll<HTMLButtonElement>('#submissions button')[2]
    assert.match(bowl.textContent!, /待確認/)
    bowl.click()
    assert.equal(doc.getElementById('draft-status')!.textContent, '待確認')
    assert.doesNotMatch(doc.getElementById('detail')!.textContent!, /查核時間|已確認未公開/)
  } finally { dom.window.close() }
})

test('staff queue and detail withhold a revision-one draft check from a revised product', () => {
  const page = readFileSync('docs/partners/FURMOSA-Staff-Review.html', 'utf8')
  const { JSDOM } = createRequire(import.meta.url)('jsdom')
  for (const [stage, label] of [['pending', '等待審核'], ['approved', '待確認']]) {
    const dom = new JSDOM(page, { runScripts: 'outside-only' })
    try {
      const doc: Document = dom.window.document
      const fixtures = doc.getElementById('review-fixtures')!
      const [bag, ...other] = JSON.parse(fixtures.textContent!)
      fixtures.textContent = JSON.stringify([{
        ...bag, stage, draftState: 'VERIFIED', checkedAt: t + 5, checkedRevision: 1,
      }, ...other])
      dom.window.eval(doc.querySelector('script:not([type])')!.textContent!)
      const [revised, , verified] = doc.querySelectorAll<HTMLButtonElement>('#submissions button')
      assert.match(revised.textContent!, new RegExp(label))
      assert.doesNotMatch(revised.textContent!, /已確認未公開|台北查核時間/)
      verified.click()
      assert.match(doc.getElementById('review-note')!.textContent!, /台北查核時間/)
      doc.getElementById('back')!.click()
      revised.click()
      assert.equal(doc.getElementById('draft-status')!.textContent, label)
      assert.doesNotMatch(doc.getElementById('detail')!.textContent!, /已確認未公開|台北查核時間/)
      assert.equal(doc.getElementById('previous')!.textContent, 'NT$390')
      assert.equal(doc.getElementById('current')!.textContent, 'NT$410')
    } finally { dom.window.close() }
  }
})

test('offline Shopify visibility reaches the draft guard without synthesizing private channel rows', async () => {
  const { evaluateShopifyReadback } = await import('../partners/shopify-readback.ts')
  const { io, rows, attempt } = sandbox()
  const ref = 'gid://shopify/Product/7'
  const shop = 'gid://shopify/Shop/1'
  const publication = 'gid://shopify/Publication/8'
  const approved = run(submit, approve).prepareDraft(target, v1, curator)
  assert.equal(approved.code, 'READY')
  if (approved.code !== 'READY') throw Error('fixture not approved')
  const { code: _, ...copy } = approved
  rows.push({ ...copy, ref, key: JSON.stringify([target.tenant, target.id, copy.approvalDigest]) })
  let creates = 0, binds = 0
  io.create = async () => { creates++ }
  io.bind = async () => { binds++; return true }
  let stage: 'quiet' | 'staged' | 'active' | 'foreign' = 'quiet'
  io.visibility = async probe => {
    const make = (kind: 'inventory' | 'product', offset: number, nodes: unknown[], status = 'DRAFT') => {
      const edges = nodes.map((node, i) => ({ node, cursor: 'synthetic-' + i }))
      const conn = { edges, pageInfo: { hasNextPage: false, endCursor: edges.at(-1)?.cursor ?? null } }
      return { request: { kind, productId: kind === 'inventory' ? null : ref, after: null, before: null, first: 10,
        last: null, reverse: false, catalogType: null, onlyPublished: kind === 'product' ? false : null },
      startedAt: probe.checkedAt + offset, finishedAt: probe.checkedAt + offset + 1,
      response: { data: { shop: { id: stage === 'foreign' ? 'gid://shopify/Shop/2' : shop },
        ...(kind === 'inventory' ? { publications: conn } : { product: { id: ref, status, resourcePublicationsV2: conn } }) } } }
    }
    const nodes = stage === 'staged' || stage === 'foreign' ?
      [{ publication: { id: publication }, publishable: { id: ref }, isPublished: false, publishDate: null }] : []
    const evidence = { probe: { ...probe }, scopes: ['read_products', 'read_publications'],
      passes: [-20, -10].map(offset => ({
        inventory: [make('inventory', offset, [{ id: publication }])],
        product: [make('product', offset + 2, nodes, stage === 'active' ? 'ACTIVE' : 'DRAFT')],
      })) }
    const result = evaluateShopifyReadback(probe, shop, evidence, 100)
    if (stage === 'quiet') assert.equal(result.reason, 'NOT_SEEN_IN_OBSERVATION')
    if (stage === 'staged') assert.equal(result.reason, 'STAGED')
    if (stage === 'active') {
      assert.equal(result.reason, 'NON_DRAFT')
      assert.equal(result.observations[0]?.published, null)
      assert.equal(result.observations[0]?.scheduled, null)
    }
    return result.observations
  }
  for (const [mode, code] of [['quiet', 'PENDING'], ['staged', 'CONFLICT'], ['active', 'CONFLICT'], ['foreign', 'PENDING']] as const) {
    stage = mode
    assert.deepEqual(await attempt(), { code })
  }
  assert.equal(rows.length, 1)
  assert.equal(creates, 0)
  assert.equal(binds, 0)
})

test('merchant revision history and exact draft bindings survive restart across delayed old readback, unrelated tenant and withdrawal', async () => {
  // Synthetic only: persist the review stream, simulated remote draft rows,
  // reservations and bindings. No real Shopify call or publication occurs.
  const dir = await mkdtemp(join(tmpdir(), 'partners-merchant-history-'))
  let db = new PGlite(dir)
  let events: ProductEvent[] = []
  let activeGrant: ProductEvent['grant'] = curator
  const attemptedBindings: { key: string; ref: string }[] = []
  const revised = { ...draft, priceTwd: 410 }
  const edit: ProductEvent = { ...submit, draft: revised, expected: v1, at: t + 2 }
  const loadEvents = async () => {
    events = (await db.query<{ body: string }>('select body from review_log order by seq')).rows
      .map(row => JSON.parse(row.body) as ProductEvent)
  }
  const append = async (e: ProductEvent) => {
    await db.query('insert into review_log(body) values ($1)', [JSON.stringify(e)])
    await loadEvents()
  }
  const readRows = async (key?: string) =>
    (await db.query<{ body: string }>('select body from simulated_remote' +
      (key === undefined ? ' order by k' : ' where k=$1'), key === undefined ? [] : [key])).rows
      .map(row => JSON.parse(row.body) as DraftEvidence)
  const reservations = async () => (await db.query<{ k: string }>('select k from reservation order by k')).rows
  const bindings = async () => (await db.query<{ k: string; ref: string }>('select k,ref from binding order by k')).rows
  const io: DraftSandbox = {
    current: () => ({ events, asOf: t + 50, grant: activeGrant }),
    async reserve(key, at) {
      return (await db.query('insert into reservation values ($1,$2) on conflict do nothing returning k',
        [key, at])).rows.length === 1
    },
    async lookup(key) { return readRows(key) },
    async create(copy) {
      const row = { ...copy, ref: 'synthetic-draft-' + copy.revision }
      await db.query('insert into simulated_remote values ($1,$2,$3)', [copy.key, row.ref, JSON.stringify(row)])
      // Unknown creation outcome: the old remote row survives a lost ACK.
      throw Error('synthetic lost response')
    },
    async visibility(probe) {
      return ['test-store', 'test-catalog'].map(channel => ({ ...probe, channel, published: false, scheduled: false }))
    },
    async bind(key, ref) {
      attemptedBindings.push({ key, ref })
      await db.query('insert into binding values ($1,$2) on conflict do nothing', [key, ref])
      return (await db.query('select 1 from binding where k=$1 and ref=$2', [key, ref])).rows.length === 1
    },
  }
  const restart = async () => {
    await db.close()
    // Rehydrate from persisted history, not the retained JS array or remote rows.
    events = []
    db = new PGlite(dir)
    await loadEvents()
  }
  try {
    await db.exec(`
      create table review_log (seq bigint generated always as identity primary key, body text not null);
      create table reservation (k text primary key, checked_at bigint not null);
      create table simulated_remote (k text primary key, ref text unique not null, body text not null);
      create table binding (k text primary key references reservation(k), ref text unique not null references simulated_remote(ref));
    `)
    await append(submit)
    await append(approve)
    const visibility = io.visibility
    io.visibility = async probe => {
      // The old response belongs to the v1 approval, but the vendor changes
      // the price before the asynchronous visibility check returns.
      await append(edit)
      return visibility(probe)
    }
    assert.deepEqual(await previewDraft(io, target, v1), { code: 'STALE_VERSION' })
    io.visibility = visibility
    const [oldDraft] = await readRows()
    assert.equal(oldDraft.revision, 1)
    assert.equal(oldDraft.draft.priceTwd, 390)
    assert.equal((await reservations()).length, 1)
    assert.deepEqual(await bindings(), [])
    assert.deepEqual(attemptedBindings, [])
    assert.deepEqual(run(...events).showcase(target.tenant), [])
    assert.equal(link(events), null)

    await restart()
    assert.deepEqual(events, [submit, approve, edit])
    assert.deepEqual(await readRows(), [oldDraft])
    const v2 = run(...events).history.at(-1)!.digest
    assert.notEqual(v1, v2)
    assert.deepEqual(await previewDraft(io, target, v1), { code: 'STALE_VERSION' })
    assert.deepEqual(await previewDraft(io, target, v2), { code: 'WRONG_STAGE' })
    assert.equal((await readRows()).length, 1)
    await append({ ...approve, expected: v2, at: t + 3, grant: { ...reviewer, subject: vendor.subject } })
    assert.equal(run(...events).decisions.at(-1), 'SELF_REVIEW')
    assert.deepEqual(await previewDraft(io, target, v2), { code: 'WRONG_STAGE' })
    await append({ ...approve, expected: v2, at: t + 4 })
    assert.deepEqual(await previewDraft(io, target, v2),
      { code: 'VERIFIED', ref: 'synthetic-draft-2', checkedAt: t + 50, checkedRevision: 2 })
    assert.deepEqual(await previewDraft(io, target, v2),
      { code: 'VERIFIED', ref: 'synthetic-draft-2', checkedAt: t + 50, checkedRevision: 2 })
    const key2 = JSON.stringify([target.tenant, target.id, v2])
    const [newDraft] = await readRows(key2)
    assert.equal(newDraft.draft.priceTwd, 410)
    assert.equal((await readRows()).length, 2)
    assert.deepEqual(await bindings(), [{ k: key2, ref: newDraft.ref }])
    const originalLookup = io.lookup
    io.lookup = async () => [oldDraft]
    assert.deepEqual(await previewDraft(io, target, v2), { code: 'CONFLICT' })
    io.lookup = originalLookup

    // A second tenant may use the same local item ID, but not the old
    // merchant's approval or its existing remote binding.
    const other = { ...target, tenant: 'shop-b' }
    const otherSubmit: ProductEvent = { ...submit, ...other, draft: revised, at: t + 5,
      grant: { ...vendor, tenant: other.tenant } }
    const otherV = run(otherSubmit).history[0].digest
    await append(otherSubmit)
    await append({ ...approve, ...other, expected: otherV, at: t + 6,
      grant: { ...reviewer, tenant: other.tenant } })
    assert.deepEqual(await previewDraft(io, other, otherV), { code: 'DENIED' })
    activeGrant = { ...curator, tenant: other.tenant }
    assert.deepEqual(await previewDraft(io, other, v2), { code: 'STALE_VERSION' })
    // Even a synthetic readback with matching local content cannot reuse
    // a ref that is already bound to another tenant's key.
    io.lookup = async key => [{ ...newDraft, key, revision: 1, approvalDigest: otherV }]
    assert.deepEqual(await previewDraft(io, other, otherV), { code: 'CONFLICT' })
    assert.deepEqual(attemptedBindings.at(-1), { key: JSON.stringify([other.tenant, other.id, otherV]), ref: newDraft.ref })
    io.lookup = originalLookup
    activeGrant = curator
    assert.equal((await readRows()).length, 2)
    assert.deepEqual(await bindings(), [{ k: key2, ref: newDraft.ref }])

    // Only the simulated catalog transition exposes a card; withdrawing
    // the same version cannot reopen it or its old sharing URL.
    await append({ ...display, expected: v2, at: t + 7 })
    assert.deepEqual(run(...events).showcase(target.tenant), [revised])
    assert.deepEqual(run(...events).showcase(other.tenant), [])
    const priorUrl = link(events)!
    assert.ok(priorUrl)
    await append({ ...withdraw, expected: v2, at: t + 8 })
    const persistedEvents = structuredClone(events)
    await restart()
    assert.deepEqual(events, persistedEvents)
    assert.equal(link(events), null)
    assert.equal(currentShareMatches(catalog(events), product, 'member', t + 50, priorUrl), false)
    assert.deepEqual(await previewDraft(io, target, v2), { code: 'WRONG_STAGE' })
    await append({ ...display, expected: v2, at: t + 9 })
    await append({ ...submit, id: 'copy', draft: { ...revised, path: '/products/copy' }, at: t + 10 })
    const result = run(...events)
    assert.deepEqual(result.decisions.slice(-2), ['WRONG_STAGE', 'ALREADY_DISPLAYED'])
    assert.deepEqual(result.showcase(target.tenant), [])
    assert.deepEqual(result.showcase(other.tenant), [])
    assert.equal(result.history.filter(row => row.stage === 'displayed').length, 1)
    assert.deepEqual((await readRows()).find(row => row.revision === 1), oldDraft)
    assert.deepEqual((await readRows()).find(row => row.revision === 2), newDraft)
    assert.deepEqual(await bindings(), [{ k: key2, ref: newDraft.ref }])
    assert.equal((await reservations()).length, 3)
  } finally {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
