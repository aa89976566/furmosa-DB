import { simulateBasket, type BasketTrial } from './allocate.ts'
import { attributeOrders, type Invite, type Observation } from './referral.ts'

// Offline replay only. An upstream adapter must resolve both channels to the
// same HQ order, provide complete financial snapshots (including cumulative
// refunds), and use a comparable source revision, never message arrival time.
export type TrialSnapshot = Observation & {
  sourceUpdatedAt: number | null
  basket: Omit<BasketTrial, 'asOf' | 'referral' | 'orderedAt'>
}

const time = (t: number | null): t is number => Number.isSafeInteger(t) && t !== null && t >= 0
const sortId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const partKey = (r: NonNullable<TrialSnapshot['basket']['refunds']>[number]) =>
  JSON.stringify([r.cents, r.parts.map(p => JSON.stringify([p.lineId, p.cents])).sort()])

// Explicit fields make equality independent of object key order, line order,
// refund retries and channel. No buyer details belong in reconciliation output.
function fingerprint(b: TrialSnapshot['basket']) {
  const lines = b.lines.map(l => JSON.stringify([l.id, l.category, l.gross, l.cost, l.fees])).sort()
  const receipts = b.receipts.map(t => JSON.stringify(t)).sort()
  const refunds = b.refunds?.map(r => JSON.stringify([r.id, partKey(r)]))
  return JSON.stringify([b.discount, b.merchandisePaid, b.shippingSubsidy, b.groupBuy,
    lines, receipts, refunds ? [...new Set(refunds)].sort() : null])
}

function financialSnapshot(rows: TrialSnapshot[], asOf: number) {
  if (rows.some(r => !time(r.sourceUpdatedAt) || r.sourceUpdatedAt < r.orderedAt || r.sourceUpdatedAt > asOf))
    return 'HOLD_SOURCE_TIME'
  // An incomplete allocation cannot be fingerprinted or treated as zero.
  // Validate the entire group first so retry order cannot change the reason.
  for (const { basket: { refunds } } of rows) {
    if (refunds === null) continue
    if (!Array.isArray(refunds)) return 'HOLD_REFUND'
    for (const r of refunds) {
      if (!r || typeof r.id !== 'string' || !Array.isArray(r.parts) || !r.parts.length)
        return 'HOLD_REFUND'
      for (const part of r.parts) {
        if (!part || typeof part.lineId !== 'string') return 'HOLD_REFUND'
      }
    }
  }
  const revisions = new Map<number, TrialSnapshot>()
  const keys = new Map<number, string>()
  for (const row of rows) {
    const t = row.sourceUpdatedAt!
    const content = fingerprint(row.basket)
    if (keys.has(t) && keys.get(t) !== content) return 'HOLD_SOURCE_CONFLICT'
    keys.set(t, content)
    revisions.set(t, row)
  }

  // A refund cannot change items or vanish in a later cumulative snapshot.
  // Unknown history is never interpreted as an explicit zero refund.
  const seen = new Map<string, string>()
  const ordered = [...revisions.keys()].sort((a,b) => a - b)
  for (const t of ordered) {
    const refunds = revisions.get(t)!.basket.refunds
    if (refunds === null) continue
    const present = new Set<string>()
    for (const r of refunds) {
      const signature = partKey(r)
      if (!r.id?.trim() || (seen.has(r.id) && seen.get(r.id) !== signature))
        return 'HOLD_REFUND_CONFLICT'
      seen.set(r.id, signature)
      present.add(r.id)
    }
    if (present.size !== seen.size) return 'HOLD_REFUND_CONFLICT'
  }
  return revisions.get(ordered[ordered.length - 1])!
}

// Pass the full retained evidence for the selected orders, not just the delta.
// Output replaces the prior preview. Never sum two runs or write payouts.
// Keep asOf and the versioned invite snapshot with the caller's batch history.
export function replayTrials(invites: readonly Invite[], batches: readonly (readonly TrialSnapshot[])[], asOf: number) {
  if (!time(asOf)) throw new RangeError('Invalid trial cutoff')
  const rows = batches.flat()
  const groups = new Map<string, TrialSnapshot[]>()
  for (const row of rows) {
    const group = groups.get(row.hqOrder) ?? []
    group.push(row)
    groups.set(row.hqOrder, group)
  }

  // Merge all checkout-bound click evidence, even when a channel delivered
  // an older financial revision. attributeOrders also checks buyer/time conflicts.
  const orders = attributeOrders(invites, rows).map(decision => {
    const { hqOrder, reason, partner, referral, version } = decision
    const info = { hqOrder, attribution: reason, attributionVersion: version }
    const hold = (code: string) => ({
      ...info, reason: code, partner: null, sourceUpdatedAt: null, totalTwd: 0, detail: null,
    })
    if (referral === 'organic' || referral === 'unknown') return hold(reason)
    if (referral.self) return hold('SELF')
    const latest = financialSnapshot(groups.get(hqOrder)!, asOf)
    if (typeof latest === 'string') return hold(latest)
    const detail = simulateBasket({ ...latest.basket, orderedAt: latest.orderedAt, asOf, referral })
    return { ...info, reason: detail.reason ?? 'TRIAL', partner,
      sourceUpdatedAt: latest.sourceUpdatedAt, totalTwd: detail.totalTwd, detail }
  })

  const totals = new Map<string, number>()
  let totalTwd = 0
  for (const order of orders) {
    if (!order.partner || !order.totalTwd) continue
    totalTwd += order.totalTwd
    if (!Number.isSafeInteger(totalTwd)) throw new RangeError('Unsafe trial total')
    totals.set(order.partner, (totals.get(order.partner) ?? 0) + order.totalTwd)
  }
  const partners = [...totals.keys()].sort(sortId).map(partner => ({ partner, totalTwd: totals.get(partner)! }))
  return { version: 'partners-replay-1', asOf, orders, partners, totalTwd }
}
