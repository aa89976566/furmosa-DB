import { createHash } from 'node:crypto'

// Offline server-side simulation. Only the draft comes from a form. The caller
// supplies canonical identities, time, media evidence and a complete serial log.
// No catalog records, publication URLs, uploads or payment instructions.
export type StoryDraft = { title: string; body: string; imageDigest: string; alt: string }
type Target = { tenant: string; author: string; id: string }
type Grant = {
  tenant: string
  subject: string
  scope: 'author' | 'review' | 'curate'
  expiresAt: number
}
export type StoryEvent = Target & {
  grant: Grant | null
  at: number
} & (
  | { action: 'submit'; expected: string | null; draft: StoryDraft
      media: { tenant: string; author: string; verifiedDigest: string } | null }
  | { action: 'approve' | 'reject' | 'display' | 'withdraw'; expected: string }
)

type Entry = Target & {
  revision: number
  digest: string
  draft: Readonly<StoryDraft>
  stage: 'pending' | 'approved' | 'rejected' | 'displayed' | 'withdrawn'
  actor: string
  at: number
}

const valid = (s: string) => typeof s === 'string' && !!s && s.trim() === s
const time = (n: number) => Number.isSafeInteger(n) && n >= 0
const identity = (e: Target) => JSON.stringify([e.tenant, e.author, e.id])
const fingerprint = (values: unknown[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex')

// Ignore title and alt for duplicate detection so relabeling cannot create
// a second card. Both still participate in version locking.
function duplicateKey(tenant: string, d: StoryDraft) {
  return fingerprint([tenant, d.body.normalize('NFC').replace(/\s+/gu, ' '), d.imageDigest])
}

function contentKey(key: string, d: StoryDraft) {
  return fingerprint([key, d.title, d.body, d.imageDigest, d.alt])
}

export function replayStories(events: readonly StoryEvent[], asOf: number) {
  if (!time(asOf)) throw new RangeError('Invalid story cutoff')
  const history: Entry[] = []
  const current = new Map<string, Entry>()
  const shown = new Map<string, string>()
  const versions = new Set<string>()

  function transition(e: StoryEvent): Entry | string {
    const { tenant, author, id, action, at, grant } = e
    if (!time(at) || at > asOf || at < (history.at(-1)?.at ?? 0)) return 'INVALID_TIME'
    if (!valid(tenant) || !valid(author) || !valid(id) || !grant || grant.tenant !== tenant ||
        !valid(grant.subject) || !time(grant.expiresAt) || at >= grant.expiresAt) return 'DENIED'
    const actor = grant.subject
    const own = actor === author && grant.scope === 'author'
    if (action === 'submit' || action === 'withdraw') {
      if (!own) return 'DENIED'
    } else if (action === 'approve' || action === 'reject') {
      if (grant.scope !== 'review') return 'DENIED'
      if (actor === author) return 'SELF_REVIEW'
    } else if (action !== 'display' || grant.scope !== 'curate' || actor === author) {
      return 'DENIED'
    }

    const key = identity(e)
    const previous = current.get(key)
    if (e.expected !== (previous?.digest ?? null)) return 'STALE_VERSION'
    if (action === 'submit') {
      if (!e.draft) return 'INVALID_DRAFT'
      const { title, body, imageDigest, alt } = e.draft
      if (![title, body, alt, imageDigest].every(valid) || !/^[a-f0-9]{64}$/.test(imageDigest))
        return 'INVALID_DRAFT'
      if (!e.media || e.media.tenant !== tenant || e.media.author !== author ||
          e.media.verifiedDigest !== imageDigest) return 'UNVERIFIED_IMAGE'
      const draft = Object.freeze({ title, body, imageDigest, alt })
      const content = contentKey(key, draft)
      if (previous && contentKey(key, previous.draft) === content) return 'UNCHANGED'
      const prior = shown.get(duplicateKey(tenant, draft))
      const correction = prior === key && previous && previous.stage !== 'withdrawn' &&
        previous.draft.body === body && previous.draft.imageDigest === imageDigest
      if (versions.has(content) || (prior && !correction))
        return 'ALREADY_DISPLAYED'
      const revision = (previous?.revision ?? 0) + 1
      const digest = fingerprint(['partners-story-v1', content, revision])
      return { tenant, author, id, revision, digest, draft, actor, at, stage: 'pending' }
    }

    if (!previous) return 'STALE_VERSION'
    const { stage, draft } = previous
    const next = { ...previous, actor, at }
    if (action === 'withdraw' && (stage === 'displayed' || stage === 'pending' || stage === 'approved'))
      return { ...next, stage: 'withdrawn' }
    if (stage === 'pending' && (action === 'approve' || action === 'reject'))
      return { ...next, stage: action === 'approve' ? 'approved' : 'rejected' }
    if (stage !== 'approved' || action !== 'display') return 'WRONG_STAGE'
    const duplicate = duplicateKey(tenant, draft)
    const prior = shown.get(duplicate)
    if (prior && prior !== key) return 'ALREADY_DISPLAYED'
    shown.set(duplicate, key)
    versions.add(contentKey(key, draft))
    return { ...next, stage: 'displayed' }
  }

  const decisions = events.map(e => {
    const result = transition(e)
    if (typeof result === 'string') return result
    current.set(identity(e), Object.freeze(result))
    history.push(result)
    return 'ACCEPTED'
  })
  // Only cards leave the simulation. Render title, body and alt as plain text.
  function cards(tenant: string) {
    return [...current.values()].filter(r => r.tenant === tenant && r.stage === 'displayed')
      .map(r => ({ kind: 'petStory' as const, ...r.draft }))
  }
  return { history: Object.freeze(history), decisions: Object.freeze(decisions), cards }
}
