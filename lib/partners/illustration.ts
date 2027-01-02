import { createHash } from 'node:crypto'

// Synthetic, serialized replay only. The caller authenticates the principals,
// binds the sample to its artist and supplies the clock and complete log.
// A match records interest only. No reservation, order, notification or payout.
type Target = { tenant: string; artist: string; id: string }
type Grant = { tenant: string; subject: string; expiresAt: number
  scope: 'artist' | 'review' | 'curate' | 'client' }
export type Service = {
  title: string
  pet: string
  style: string
  priceTwd: number
  days: number
  sampleDigest: string
}
export type Brief = { pet: string; budgetTwd: number; maxDays: number }
type RequestRef = { client: string; requestId: string }
export type IllustrationEvent = Target & { grant: Grant | null; at: number } & (
  | { action: 'submit'; expected: string | null; service: Service
      proof: { tenant: string; artist: string; verifiedDigest: string } | null }
  | { action: 'approve' | 'reject' | 'display' | 'withdraw'; expected: string }
  | (RequestRef & { action: 'request'; expected: string; brief: Brief })
  | (RequestRef & { action: 'accept' | 'decline' | 'cancel'; expected: string })
)
type Listing = Target & {
  service: Readonly<Service>
  digest: string
  revision: number
  stage: 'pending' | 'approved' | 'rejected' | 'displayed' | 'withdrawn'
}
type Inquiry = RequestRef & {
  listing: Readonly<Listing>
  brief: Readonly<Brief>
  state: 'waiting' | 'matched' | 'declined' | 'cancelled' | 'invalidated'
}
type Change = { actor: string; at: number } & (
  | { kind: 'listing'; value: Readonly<Listing> }
  | { kind: 'inquiry'; value: Readonly<Inquiry> }
)
const key = (s: string) => typeof s === 'string' && !!s && s.trim() === s
const time = (n: number) => Number.isSafeInteger(n) && n >= 0
const positive = (n: number) => time(n) && n > 0
const hash = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const target = (t: Target) => JSON.stringify([t.tenant, t.artist, t.id])
const validBrief = (b: Brief) => b && key(b.pet) && positive(b.budgetTwd) && positive(b.maxDays)
const fits = (s: Service, b: Brief) =>
  s.pet === b.pet && s.priceTwd <= b.budgetTwd && s.days <= b.maxDays

// A changed price, title or turnaround cannot create a second listing for
// the same artist, sample, pet and style. This is a conservative preview rule.
function family(t: Target, s: Service) {
  const clean = (x: string) => x.normalize('NFC').replace(/\s+/gu, ' ')
  return hash([t.tenant, t.artist, s.sampleDigest, clean(s.pet), clean(s.style)])
}

export function replayIllustrations(events: readonly IllustrationEvent[], asOf: number) {
  if (!time(asOf)) throw new RangeError('Invalid cutoff')
  const listings = new Map<string, Listing>()
  const inquiries = new Map<string, Inquiry>()
  const history: Change[] = []
  const displayed = new Map<string, string>()
  const retired = new Set<string>()
  const used = new Set<string>()

  function transition(e: IllustrationEvent) {
    const { tenant, artist, id, action, grant, at } = e
    if (!time(at) || at > asOf || at < (history.at(-1)?.at ?? 0)) return 'INVALID_TIME'
    if (!key(tenant) || !key(artist) || !key(id) || !grant || !key(grant.subject) ||
        grant.tenant !== tenant || !time(grant.expiresAt) || at >= grant.expiresAt) return 'DENIED'
    const actor = grant.subject
    const owner = actor === artist && grant.scope === 'artist'
    const k = target(e)
    const old = listings.get(k)

    function record(ref: string, value: Inquiry) {
      inquiries.set(ref, Object.freeze(value))
      history.push(Object.freeze({ kind: 'inquiry', actor, at, value }))
      return 'ACCEPTED'
    }
    function save(value: Listing) {
      listings.set(k, Object.freeze(value))
      history.push(Object.freeze({ kind: 'listing', actor, at, value }))
      if (old?.stage === 'displayed') {
        for (const [ref, q] of inquiries) {
          if (q.listing.digest === old.digest && q.state === 'waiting')
            record(ref, { ...q, state: 'invalidated' })
        }
      }
      return 'ACCEPTED'
    }

    if (action === 'request' || action === 'cancel' || action === 'accept' || action === 'decline') {
      const { client, requestId } = e
      if (!key(client) || !key(requestId) || client === artist) return 'DENIED'
      if (action === 'request' || action === 'cancel') {
        if (actor !== client || grant.scope !== 'client') return 'DENIED'
      } else if (!owner) return 'DENIED'
      if (!old || old.digest !== e.expected) return 'STALE_VERSION'
      if (old.stage !== 'displayed') return 'NOT_LISTED'
      const ref = JSON.stringify([tenant, client, requestId])
      const prior = inquiries.get(ref)
      if (action === 'request') {
        if (!validBrief(e.brief)) return 'INVALID_BRIEF'
        const { pet, budgetTwd, maxDays } = e.brief
        const brief = Object.freeze({ pet, budgetTwd, maxDays })
        if (prior) return prior.listing.digest === old.digest &&
          JSON.stringify(prior.brief) === JSON.stringify(brief) ? 'REPLAY' : 'REQUEST_CONFLICT'
        if (!fits(old.service, brief)) return 'NO_FIT'
        for (const q of inquiries.values()) {
          if (q.client === client && q.listing.digest === old.digest &&
              (q.state === 'waiting' || q.state === 'matched')) return 'DUPLICATE_REQUEST'
        }
        return record(ref, { listing: old, client, requestId, brief, state: 'waiting' })
      }
      if (!prior || prior.listing.digest !== old.digest || prior.state !== 'waiting')
        return 'NO_PENDING_REQUEST'
      return record(ref, { ...prior, state: action === 'accept' ? 'matched' :
        action === 'cancel' ? 'cancelled' : 'declined' })
    }

    if (action === 'submit' || action === 'withdraw') {
      if (!owner) return 'DENIED'
    } else if (action === 'approve' || action === 'reject') {
      if (grant.scope !== 'review' || actor === artist) return 'DENIED'
    } else if (action !== 'display' || grant.scope !== 'curate' || actor === artist) return 'DENIED'
    if (e.expected !== (old?.digest ?? null)) return 'STALE_VERSION'
    if (action === 'submit') {
      if (!e.service) return 'INVALID_SERVICE'
      const { title, pet, style, priceTwd, days, sampleDigest } = e.service
      if (![title, pet, style, sampleDigest].every(key) || !positive(priceTwd) || !positive(days) ||
          !/^[a-f0-9]{64}$/.test(sampleDigest)) return 'INVALID_SERVICE'
      if (!e.proof || e.proof.tenant !== tenant || e.proof.artist !== artist ||
          e.proof.verifiedDigest !== sampleDigest) return 'UNVERIFIED_SAMPLE'
      const service = Object.freeze({ title, pet, style, priceTwd, days, sampleDigest })
      if (old && JSON.stringify(old.service) === JSON.stringify(service)) return 'UNCHANGED'
      const group = family(e, service)
      const prior = displayed.get(group)
      if (used.has(hash([k, service])) || retired.has(group) || (prior && prior !== k))
        return 'ALREADY_DISPLAYED'
      const revision = (old?.revision ?? 0) + 1
      const digest = hash(['illustration-v1', k, revision, service])
      return save({ tenant, artist, id, revision, digest, service, stage: 'pending' })
    }
    if (!old) return 'STALE_VERSION'
    if (action === 'withdraw' && old.stage !== 'withdrawn' && old.stage !== 'rejected') {
      const group = family(e, old.service)
      if (displayed.get(group) === k) retired.add(group)
      return save({ ...old, stage: 'withdrawn' })
    }
    if ((action === 'approve' || action === 'reject') && old.stage === 'pending')
      return save({ ...old, stage: action === 'approve' ? 'approved' : 'rejected' })
    if (action !== 'display' || old.stage !== 'approved') return 'WRONG_STAGE'
    const group = family(e, old.service)
    const prior = displayed.get(group)
    if (prior && prior !== k) return 'ALREADY_DISPLAYED'
    displayed.set(group, k)
    used.add(hash([k, old.service]))
    return save({ ...old, stage: 'displayed' })
  }

  const decisions = events.map(transition)
  // Only projected cards are public to the selected tenant. Never expose the
  // internal history, request data, principal IDs or grants through this view.
  function cards(tenant: string, brief?: Brief) {
    if (brief !== undefined && !validBrief(brief)) return []
    return [...listings.values()].filter(r => r.tenant === tenant && r.stage === 'displayed' &&
      (!brief || fits(r.service, brief))).map(r => ({ version: r.digest, ...r.service }))
  }
  return { cards, history: Object.freeze(history), decisions: Object.freeze(decisions),
    inquiries: Object.freeze([...inquiries.values()]) }
}
