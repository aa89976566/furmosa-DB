import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { replayStories, type StoryEvent, type StoryDraft } from '../partners/story-review.ts'

const target = { tenant: 'demo', author: 'writer', id: 'one' }
const grant = { tenant: 'demo', scope: 'author', subject: 'writer', expiresAt: 100 } as const
const review = { ...grant, scope: 'review', subject: 'reader' } as const
const curate = { ...grant, scope: 'curate', subject: 'editor' } as const
const draft = { title: '阿栗的慢遊路線', body: '今天走到榕樹下，阿栗就停下來吹風。稍微休息，我們再一起回家。',
  imageDigest: 'a'.repeat(64), alt: '老狗阿栗在榕樹下休息' }
const media = { tenant: 'demo', author: 'writer', verifiedDigest: draft.imageDigest }
const submit = { ...target, action: 'submit', grant, at: 1, expected: null, draft, media } as const
const run = (...events: StoryEvent[]) => replayStories(events, 99)
const v1 = run(submit).history[0].digest
const approve = { ...target, action: 'approve', grant: review, expected: v1, at: 2 } as const
const display = { ...target, action: 'display', grant: curate, expected: v1, at: 3 } as const
const withdraw = { ...target, action: 'withdraw', grant, expected: v1, at: 4 } as const
const live = [submit, approve, display]
const edit = (patch: Partial<StoryDraft>) => ({ ...submit, expected: v1, at: 4,
  draft: { ...draft, ...patch }, media: { ...media, verifiedDigest: patch.imageDigest ?? draft.imageDigest } })

test('pet stories never inherit official paths, publication, author IDs or private fields', () => {
  const input = { ...draft, path: '/blogs/official', kind: 'officialArticle', publisher: 'owner',
    publication: true, reviewer: 'writer', author: 'someone-else', uploadUrl: 'private' }
  const first = { ...submit, draft: input }
  assert.deepEqual(run(first, approve).cards('demo'), [])
  const replay = run(first, approve, display)
  input.title = 'changed'
  const card = { kind: 'petStory', ...draft }
  assert.deepEqual(replay.cards('demo'), [card])
  replay.cards('demo')[0].body = 'changed'
  assert.deepEqual(replay.cards('demo'), [card])
  assert.deepEqual(replay.cards('other'), [])
  assert.ok(Object.isFrozen(replay.history) && Object.isFrozen(replay.history[0].draft))
  assert.ok(Object.isFrozen(replay.history[0]) && Object.isFrozen(replay.decisions))
})

test('verified media is required per author, tenant and exact image', () => {
  for (const proof of [null, { ...media, tenant: 'x' }, { ...media, author: 'x' },
    { ...media, verifiedDigest: 'b'.repeat(64) }]) {
    const replay = run({ ...submit, media: proof })
    assert.deepEqual(replay.decisions, ['UNVERIFIED_IMAGE'])
    assert.equal(replay.history.length, 0)
  }
  for (const patch of [{ title: ' ' }, { body: '' }, { alt: '' }, { imageDigest: 'photo.jpg' }])
    assert.equal(run({ ...submit, draft: { ...draft, ...patch } }).decisions[0], 'INVALID_DRAFT')
})

test('one author cannot act on another story or approve, reject or curate their own', () => {
  for (const bad of [null, { ...grant, tenant: 'b' }, { ...grant, subject: 'other' },
    { ...grant, expiresAt: 1 }, review]) {
    assert.equal(run({ ...submit, grant: bad }).decisions[0], 'DENIED')
  }
  const self = { ...approve, grant: { ...review, subject: 'writer' } }
  const result = run(submit, self, { ...self, action: 'reject' }, approve,
    { ...display, grant: { ...curate, subject: 'writer' } }, display,
    { ...withdraw, grant: { ...grant, subject: 'other' } })
  assert.deepEqual(result.decisions, ['ACCEPTED','SELF_REVIEW','SELF_REVIEW','ACCEPTED','DENIED','ACCEPTED','DENIED'])
  assert.equal(result.cards('demo').length, 1)
})

test('local IDs are scoped to both author and tenant, even for identical drafts', () => {
  for (const [author, tenant] of [['writer','elsewhere'],['other','demo']]) {
    const second = { ...submit, author, tenant, grant: { ...grant, subject: author, tenant },
      media: { ...media, author, tenant } }
    const result = run(submit, second, { ...approve, tenant, author, grant: { ...review, tenant } })
    assert.deepEqual(result.decisions, ['ACCEPTED', 'ACCEPTED', 'STALE_VERSION'])
    assert.notEqual(result.history[0].digest, result.history[1].digest)
  }
})

test('editing any reviewed field hides the old card and invalidates earlier decisions', () => {
  for (const patch of [{ title: '午後散步' }, { body: '回家囉' }, { alt: '榕樹下的阿栗' },
    { imageDigest: 'b'.repeat(64) }]) {
    const change = edit(patch)
    const result = run(...live, change, { ...approve, at: 5 }, { ...display, at: 6 })
    assert.deepEqual(result.decisions.slice(-3), ['ACCEPTED','STALE_VERSION','STALE_VERSION'])
    assert.deepEqual(result.cards('demo'), [])
    const expected = result.history[3].digest
    assert.equal(result.history[3].revision, 2)
    assert.deepEqual(result.history[2].draft, draft)
    const next = run(...live, change, { ...approve, expected, at: 5 }, { ...display, expected, at: 6 })
    assert.deepEqual(next.cards('demo'), [{ kind: 'petStory', ...draft, ...patch }])
  }
})

test('rejection and withdrawal prevent display and replay of prior decisions', () => {
  const rejected = { ...approve, action: 'reject' } as const
  assert.deepEqual(run(submit, rejected, approve, display).decisions.slice(-2), ['WRONG_STAGE','WRONG_STAGE'])
  for (let n = 1; n <= 3; n++) {
    const result = run(...live.slice(0,n), withdraw, { ...approve, at: 5 }, { ...display, at: 6 })
    assert.deepEqual(result.cards('demo'), [])
    assert.deepEqual(result.decisions.slice(-3), ['ACCEPTED','WRONG_STAGE','WRONG_STAGE'])
  }
  assert.equal(run(...live, withdraw, edit({ title: '換標題' })).decisions.at(-1), 'ALREADY_DISPLAYED')
  assert.equal(run(...live, display).decisions.at(-1), 'WRONG_STAGE')
  assert.equal(run(...live, edit({})).decisions.at(-1), 'UNCHANGED')
})

test('two approvals before display cannot duplicate a renamed story, even after withdrawal', () => {
  const twin = { ...submit, id: 'two', draft: { ...draft, title: '換標題', alt: '另一圖說' } }
  const expected = run(twin).history[0].digest
  const both = [submit, twin, approve, { ...approve, id: 'two', expected }, display]
  const duplicate = { ...display, id: 'two', expected, at: 5 }
  assert.equal(run(...both, duplicate).decisions.at(-1), 'ALREADY_DISPLAYED')
  assert.equal(run(...both, withdraw, duplicate).decisions.at(-1), 'ALREADY_DISPLAYED')
  assert.equal(run(...live, { ...twin, at: 4 }).decisions.at(-1), 'ALREADY_DISPLAYED')
})

test('replay is deterministic and ignores future, backdated and invalid times', () => {
  assert.deepEqual(run(...live).history, run(...live).history)
  assert.deepEqual(replayStories(live, 2).cards('demo'), [])
  assert.deepEqual(run(...live, { ...withdraw, at: 2 }, { ...withdraw, at: NaN }).decisions.slice(-2),
    ['INVALID_TIME','INVALID_TIME'])
  assert.throws(() => replayStories([], NaN), RangeError)
})

test('all eight offline story snapshots match the replay, including stale approval', () => {
  const page = readFileSync('docs/partners/FURMOSA-Stories.html', 'utf8')
  const steps = [...page.matchAll(/data-step="([^"]+)"/g)].map(m => m[1])
  const body = '以前是我牽阿栗去公園，現在換牠帶路。今天只走到巷口的榕樹，我們就坐下來，一起看了三班公車。'
  const change = edit({ body })
  const expected = run(...live, change).history[3].digest
  const events: StoryEvent[] = [...live, change, { ...approve, at: 5 }, { ...approve, expected, at: 6 },
    { ...display, expected, at: 7 }, { ...withdraw, expected, at: 8 }]
  assert.deepEqual(steps, events.map((_, i) => {
    const snapshot = run(...events.slice(0, i + 1))
    const { stage, revision } = snapshot.history.at(-1)!
    const cards = snapshot.cards('demo')
    if (cards.length) assert.equal(cards[0].body, i === 2 ? draft.body : body)
    return [stage, revision, cards.length, snapshot.decisions.at(-1)].join(',')
  }))
  for (const text of [draft.title, draft.body, draft.alt, body]) assert.ok(page.includes(text))
  assert.doesNotMatch(page, /fetch\(|https?:\/\/|localStorage|innerHTML|<form/)
})
