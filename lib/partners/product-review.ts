import { reviewDigest, type CatalogRecord } from './catalog.ts'

// Synthetic, server-side rehearsal only. The caller supplies the complete
// ordered history, canonical principal/tenant IDs, grant and event time.
// Never accept a grant, clock, or previous state from a merchant form.
type Grant = {
  tenant: string
  subject: string
  scope: 'submit' | 'review' | 'curate'
  expiresAt: number
}
export type ProductDraft = {
  path: string
  title: string
  priceTwd: number
  imageDigest: string // SHA-256 of the reviewed image, not a mutable URL
}
type Target = { tenant: string; id: string }
export type ProductEvent = Target & {
  grant: Grant | null
  at: number
} & (
  | { action: 'submit'; expected: string | null; draft: ProductDraft }
  | { action: 'approve' | 'reject' | 'display' | 'withdraw'; expected: string }
)

type Stage = 'pending' | 'approved' | 'rejected' | 'displayed' | 'withdrawn'
type Entry = {
  record: CatalogRecord
  digest: string
  stage: Stage
  actor: string
  at: number
}
const key = (s: string) => typeof s === 'string' && !!s && s.trim() === s
const time = (n: number) => Number.isSafeInteger(n) && n >= 0
const identity = (t: Target) => JSON.stringify([t.tenant, t.id])
const validPath = /^\/products\/[\p{L}\p{N}_-]+$/u

function permitted(grant: Grant | null, target: Target, scope: Grant['scope'], at: number): grant is Grant {
  return !!grant && key(target.tenant) && key(target.id) && grant.tenant === target.tenant &&
    grant.scope === scope && key(grant.subject) && time(grant.expiresAt) && at < grant.expiresAt
}

function content(d: ProductDraft) {
  if (!d || !key(d.title) || !key(d.path) || !validPath.test(d.path) ||
      !Number.isSafeInteger(d.priceTwd) || d.priceTwd <= 0 ||
      !key(d.imageDigest) || !/^[a-f0-9]{64}$/.test(d.imageDigest)) return null
  // Copy only the supported fields in a fixed order. The path is covered by reviewDigest.
  return JSON.stringify({ title: d.title, priceTwd: d.priceTwd, imageDigest: d.imageDigest })
}

function transition(e: ProductEvent, current: Map<string, Entry>, history: Entry[]): Entry | string {
  const { grant, tenant, id, action, at } = e
  const required = action === 'submit' ? 'submit' :
    action === 'approve' || action === 'reject' ? 'review' : 'curate'
  if (!permitted(grant, e, required, at)) return 'DENIED'
  const actor = grant.subject

  const previous = current.get(identity(e))
  if (e.expected !== (previous?.digest ?? null)) return 'STALE_VERSION'
  if (action === 'submit') {
    const payload = content(e.draft)
    if (!payload) return 'INVALID_DRAFT'
    if (previous?.record.content === payload && previous.record.path === e.draft.path)
      return 'UNCHANGED'
    // Replaying an already displayed payload under another local ID or path
    // must not reopen it. Scope this check to the verified merchant.
    if (history.some(h => h.stage === 'displayed' && h.record.tenant === tenant &&
        h.record.content === payload)) return 'ALREADY_DISPLAYED'
    const record: CatalogRecord = {
      tenant, id, kind: 'product', submitter: actor, path: e.draft.path,
      revision: (previous?.record.revision ?? 0) + 1,
      content: payload, approval: null, publication: null,
    }
    return { record, actor, at, digest: reviewDigest(record), stage: 'pending' }
  }

  if (!previous) return 'STALE_VERSION'
  const { record, digest, stage } = previous
  if (digest !== reviewDigest(record)) return 'STALE_VERSION'
  if (action === 'approve' || action === 'reject') {
    if (actor === record.submitter) return 'SELF_REVIEW'
    if (stage !== 'pending') return 'WRONG_STAGE'
    const approval = action === 'approve' ? { digest, at, reviewer: actor } : null
    return { record: { ...record, approval }, actor, at, digest, stage: approval ? 'approved' : 'rejected' }
  }
  if (action === 'withdraw' && stage === 'displayed') {
    return { record: { ...record, publication: null }, actor, at, digest, stage: 'withdrawn' }
  }
  if (action !== 'display' || stage !== 'approved' || record.approval?.digest !== digest)
    return 'WRONG_STAGE'
  // Two matching drafts may both be pending before the first display.
  if (history.some(h => h.stage === 'displayed' && h.record.tenant === tenant &&
      h.record.content === record.content)) return 'ALREADY_DISPLAYED'
  for (const item of current.values()) {
    if (item.stage === 'displayed' && item.record.path === record.path) return 'PATH_CONFLICT'
  }
  const publication = { digest, at, publisher: actor }
  return { record: { ...record, publication }, actor, at, digest, stage: 'displayed' }
}

// Keep history, decisions and current records internal. A preview display
// only simulates the publication fields for the existing catalog checks.
// Serialize commands against one authoritative stream. No storage or I/O.
export function replayProducts(events: readonly ProductEvent[], asOf: number) {
  if (!time(asOf)) throw new RangeError('Invalid review cutoff')
  const current = new Map<string, Entry>()
  const history: Entry[] = []
  const decisions = events.map(e => {
    if (!time(e.at) || e.at > asOf || e.at < (history.at(-1)?.at ?? 0)) return 'INVALID_TIME'
    const result = transition(e, current, history)
    if (typeof result === 'string') return result
    if (result.record.approval) Object.freeze(result.record.approval)
    if (result.record.publication) Object.freeze(result.record.publication)
    Object.freeze(result.record)
    current.set(identity(e), Object.freeze(result))
    history.push(result)
    return 'ACCEPTED'
  })
  const records = [...current.values()].map(item => item.record)
  // Test-only handoff. Rebuild this replay from trusted history with the
  // current server time before each preparation. No writes or publication.
  function prepareDraft(target: Target, expected: string, grant: Grant | null) {
    if (!permitted(grant, target, 'curate', asOf)) return { code: 'DENIED' } as const
    const entry = current.get(identity(target))
    if (!entry || entry.digest !== expected) return { code: 'STALE_VERSION' } as const
    const { record, digest, stage } = entry
    if (stage !== 'approved' || record.approval?.digest !== digest)
      return { code: 'WRONG_STAGE' } as const
    const { title, priceTwd, imageDigest } = JSON.parse(record.content) as Omit<ProductDraft, 'path'>
    return {
      code: 'READY',
      status: 'DRAFT',
      approvalDigest: digest,
      revision: record.revision,
      draft: { path: record.path, title, priceTwd, imageDigest },
    } as const
  }

  // Only these fields may leave the simulation for the selected storefront.
  function showcase(tenant: string): ProductDraft[] {
    const cards: ProductDraft[] = []
    for (const { record, stage } of current.values()) {
      if (record.tenant !== tenant || stage !== 'displayed') continue
      const { title, priceTwd, imageDigest } = JSON.parse(record.content)
      cards.push({ title, priceTwd, imageDigest, path: record.path })
    }
    return cards
  }
  return { decisions, history: Object.freeze(history), records: Object.freeze(records), prepareDraft, showcase }
}
