import { createHash } from 'node:crypto'
import { currentShareMatches, type ShareCatalog } from './catalog.ts'
import { reconcileHq, type HqInput } from './hq.ts'
import { attributeOrders } from './referral.ts'

// Offline alternative breakdown of the trial ceiling, NEVER additional earnings.
// Supply a trusted single-tenant catalog as captured at the click, immutable
// checkout links and complete HQ history. No browser claims, artist inquiries,
// current content substitutions, ledger writes or default commission rates.
type Share = { author: string; bps: number }
export type AuthorTerms = {
  tenant: string
  articleId: string
  revisionDigest: string
  version: string
  approvedAt: number
  approvedBy: string
  shares: readonly Share[]
}
export type ArticleLink = {
  tenant: string
  store: string
  hqOrder: string
  clickId: string
  url: string
  termsDigest: string
}
const key = (s: string) => typeof s === 'string' && !!s && s.trim() === s
const cmp = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const hash = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

// Checksum for version binding, not authentication. Approval and authorship
// must be independently verified by the caller before capturing the link.
export function authorTermsDigest(t: AuthorTerms) {
  const shares = [...t.shares].sort((a,b) => cmp(a.author,b.author))
  return hash(['author-terms-1', t.tenant, t.articleId, t.revisionDigest, t.version,
    t.approvedAt, t.approvedBy, shares.map(s => [s.author, s.bps])])
}

function validTerms(t: AuthorTerms, tenant: string, owner: string) {
  if (!t || t.tenant !== tenant || !key(t.articleId) || !key(t.version) ||
      !key(t.revisionDigest) || !/^[a-f0-9]{64}$/.test(t.revisionDigest) ||
      t.approvedBy !== owner || !key(owner) || !Number.isSafeInteger(t.approvedAt) ||
      t.approvedAt < 0 || !Array.isArray(t.shares) || !t.shares.length) return false
  let remaining = 10000
  const seen = new Set<string>()
  for (const share of t.shares) {
    if (!share || !key(share.author) || share.author === owner || seen.has(share.author) ||
        !Number.isSafeInteger(share.bps) || share.bps <= 0 || share.bps > remaining) return false
    seen.add(share.author)
    remaining -= share.bps
  }
  return true
}

export function previewAuthorShares(tenant: string, catalog: ShareCatalog, inputs: readonly HqInput[],
    links: readonly ArticleLink[], terms: readonly AuthorTerms[], asOf: number) {
  if (!key(tenant)) throw new RangeError('Invalid tenant')
  const { preview, blocked } = reconcileHq(catalog.invites, inputs, asOf)
  const observations = new Map<string, HqInput[]>()
  for (const row of inputs) {
    const group = observations.get(row.order.id) ?? []
    group.push(row)
    observations.set(row.order.id, group)
  }
  const totals = new Map<string, number>()
  // A reused version label with two different approved schedules is ambiguous.
  const schedules = new Map<string, AuthorTerms>()
  const variants = new Map<string, Set<string>>()
  const label = (t: AuthorTerms) => JSON.stringify([t.articleId, t.revisionDigest, t.version])
  for (const t of terms) {
    if (!t || t.tenant !== tenant) continue
    const group = variants.get(label(t)) ?? new Set<string>()
    if (validTerms(t, tenant, catalog.owner)) {
      const digest = authorTermsDigest(t)
      schedules.set(digest, t)
      group.add(digest)
    } else {
      // A malformed copy of this exact version cannot silently fall back.
      group.add('invalid')
    }
    variants.set(label(t), group)
  }
  const hold = (hqOrder: string, reason: string, ceilingTwd: number) => Object.freeze({
    hqOrder, reason, ceilingTwd, assignedTwd: 0, unassignedTwd: ceilingTwd,
    termsDigest: null, lines: Object.freeze([]),
  })
  const orders = preview.orders.map(order => {
    const { hqOrder, totalTwd: ceiling, partner, detail } = order
    const skip = (reason: string) => hold(hqOrder, reason, ceiling)
    if (order.reason !== 'TRIAL' || !partner || !detail?.trial) return skip(order.reason)
    if (!ceiling) return skip('NO_ELIGIBLE_AMOUNT')
    const rows = observations.get(hqOrder)!
    const [decision] = attributeOrders(catalog.invites, rows.map(r => r.evidence))
    if (decision.partner !== partner || typeof decision.referral !== 'object') return skip('HOLD_CLICK')
    const at = decision.referral.clickedAt
    const code = catalog.invites.find(i => i.member === partner)!.code.trim().toUpperCase()
    const ids = new Set(rows.flatMap(r => r.evidence.clicks ?? [])
      .filter(c => c.at === at && c.code.trim().toUpperCase() === code).map(c => c.id))
    // Same referrer at the same instant can still mean two different articles.
    if (ids.size !== 1) return skip('HOLD_CLICK')
    const linked = links.filter(l => l.hqOrder === hqOrder && ids.has(l.clickId))
    const [link] = linked
    if (!link || linked.some(l => l.tenant !== tenant || l.store !== rows[0].order.externalStore ||
        l.termsDigest !== link.termsDigest || l.url !== link.url)) return skip('HOLD_LINK')
    const plan = schedules.get(link.termsDigest)
    if (!plan || variants.get(label(plan))?.size !== 1 || plan.approvedAt > at ||
        plan.shares.some(s => s.author === rows[0].evidence.buyer)) return skip('HOLD_TERMS')
    const target = { tenant, id: plan.articleId, kind: 'officialArticle' } as const
    if (!currentShareMatches(catalog, target, partner, at, link.url) ||
        new URL(link.url).searchParams.get('fm_rev') !== plan.revisionDigest)
      return skip('HOLD_ARTICLE')

    const shares = [...plan.shares].sort((a,b) => cmp(a.author,b.author))
    let assignedTwd = 0
    const lines = detail.trial.rows.map(line => {
      const amounts = shares.map(({ author, bps }) => {
        // Per line, floor each author's share to TWD. Keep all residue visible.
        const twd = Number(BigInt(line.twd) * BigInt(bps) / 10000n)
        assignedTwd += twd
        if (twd) totals.set(author, (totals.get(author) ?? 0) + twd)
        return Object.freeze({ author, bps, twd })
      })
      return Object.freeze({ id: line.id, reason: line.reason, ceilingTwd: line.twd,
        amounts: Object.freeze(amounts), unassignedTwd: line.twd - amounts.reduce((s,a) => s+a.twd,0) })
    })
    return Object.freeze({ hqOrder, reason: 'PREVIEW', ceilingTwd: ceiling, assignedTwd,
      unassignedTwd: ceiling - assignedTwd, termsDigest: link.termsDigest, lines: Object.freeze(lines) })
  })
  for (const row of blocked) orders.push(hold(row.hqOrder, row.reasons[0], 0))
  orders.sort((a,b) => cmp(a.hqOrder,b.hqOrder))
  const authors = [...totals.keys()].sort().map(author => Object.freeze({ author, twd: totals.get(author)! }))
  const assignedTwd = authors.reduce((sum,a) => sum + a.twd, 0)
  return Object.freeze({ version: 'author-preview-1', kind: 'ESTIMATE_ONLY', tenant, asOf,
    orders: Object.freeze(orders), authors: Object.freeze(authors), ceilingTwd: preview.totalTwd,
    assignedTwd, unassignedTwd: preview.totalTwd - assignedTwd } as const)
}
