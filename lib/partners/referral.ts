import type { TrialOrder } from './trial.ts'

// Synthetic, preverified snapshots only. No raw browser identifiers or contact data.
// Codes are opaque and never reassigned. Membership spans [from, until).
export type Invite = { member: string; code: string; from: number; until: number | null }
type Touch = { id: string; buyer: string | null; code: string; at: number }
export type Observation = {
  hqOrder: string
  source: 'line' | 'shopify'
  buyer: string | null
  orderedAt: number
  // Only evidence bound to this checkout. Null means missing history.
  clicks: readonly Touch[] | null
}
const key = (s: string | null) => !!s && s.trim() === s
const time = (t: number) => Number.isSafeInteger(t) && t >= 0
const normalize = (s: string) => /^[a-z0-9]{6,24}$/i.test(s.trim()) ? s.trim().toUpperCase() : ''
const active = (p: Invite, t: number) => p.from <= t && (p.until === null || t < p.until)

function directory(invites: readonly Invite[]) {
  const members = new Set<string>()
  const codes = new Map<string, Invite>()
  for (const p of invites) {
    const code = normalize(p.code)
    if (!key(p.member) || !code || members.has(p.member) || codes.has(code) ||
        !time(p.from) || (p.until !== null && (!time(p.until) || p.until <= p.from))) return null
    codes.set(code, p)
    members.add(p.member)
  }
  return codes
}

// Path supplied by a trusted catalog of approved, already public content.
export function shareUrl(invites: readonly Invite[], member: string, path: string, at: number) {
  const validPath = /^\/(?:products|blogs\/[\p{L}\p{N}_-]+)\/[\p{L}\p{N}_-]+$/u
  if (!time(at) || !validPath.test(path)) return null
  const codes = directory(invites)
  if (!codes) return null
  for (const [code, p] of codes) {
    if (p.member === member && active(p, at)) {
      const url = new URL(path, 'https://furmosa.com')
      url.searchParams.set('ref', code)
      return url.href
    }
  }
  return null
}

type Decision = { reason: string; partner: string | null; referral: TrialOrder['referral'] }
function hold(reason: string): Decision {
  return { reason, partner: null, referral: 'unknown' }
}

// Both articles and products qualify across eligible basket lines; trial.ts
// still excludes gifts, external products, group sales and low margins.
function resolve(rows: Observation[], codes: ReturnType<typeof directory>): Decision {
  const { buyer, orderedAt } = rows[0]
  if (!time(orderedAt) || rows.some(r => r.buyer !== buyer || r.orderedAt !== orderedAt))
    return hold('ORDER_CONFLICT')
  if (rows.some(r => !r.clicks)) return hold('MISSING_HISTORY')
  const touches = rows.flatMap(r => r.clicks ?? [])
  if (!touches.length) return { reason: 'ORGANIC', partner: null, referral: 'organic' }
  if (!codes) return hold('INVALID_DIRECTORY')
  if (!key(buyer) || touches.some(c => c.buyer !== buyer)) return hold('UNVERIFIED_BUYER')
  if (touches.some(c => !key(c.id) || !time(c.at))) return hold('INVALID_CLICK')
  const seen = new Map<string, string>()
  let latest = -1
  const winners = new Set<string>()
  for (const c of touches) {
    const code = normalize(c.code)
    const fingerprint = JSON.stringify([c.at, code])
    if (seen.has(c.id) && seen.get(c.id) !== fingerprint) return hold('CLICK_CONFLICT')
    seen.set(c.id, fingerprint)
    if (c.at > orderedAt || orderedAt - c.at > 7 * 86400000 || c.at < latest) continue
    const p = codes.get(code)
    if (!p || !active(p, c.at) || !active(p, orderedAt)) continue
    if (c.at > latest) winners.clear()
    latest = c.at
    winners.add(p.member)
  }
  if (!winners.size) return hold('NO_VALID_CLICK')
  if (winners.size > 1) return hold('TIED_CLICK')
  const [partner] = winners
  const self = partner === buyer
  return { reason: self ? 'SELF' : 'MATCH', partner: self ? null : partner,
    referral: { clickedAt: latest, self } }
}

// One batch decision per canonical HQ order. Never infer links from phone/email.
export function attributeOrders(invites: readonly Invite[], observations: readonly Observation[]) {
  const codes = directory(invites)
  const groups = new Map<string, Observation[]>()
  for (const row of observations) {
    if (!key(row.hqOrder)) throw new Error('Missing canonical HQ order')
    const group = groups.get(row.hqOrder) ?? []
    group.push(row)
    groups.set(row.hqOrder, group)
  }
  return [...groups.keys()].sort().map(hqOrder => ({
    hqOrder, version: 'referral-trial-1', ...resolve(groups.get(hqOrder)!, codes),
  }))
}
