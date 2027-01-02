import type { reconcileHq } from './hq.ts'

// Offline projection only. Both inputs are trusted server-side snapshots for
// the same trial. Never build access from a URL, referral code or request body.
// The caller resolves the current permission on every read. No target ID input.
type Access = {
  scope: 'partners:read-own'
  subject: string
  expiresAt: number
}
type Report = ReturnType<typeof reconcileHq>

const valid = (n: number) => Number.isSafeInteger(n) && n >= 0
const taipei = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function memberEarnings(access: Access | null, report: Report, now: number) {
  if (access?.scope !== 'partners:read-own' || typeof access.subject !== 'string' ||
      !access.subject || access.subject.trim() !== access.subject ||
      !valid(now) || !valid(access.expiresAt) || now >= access.expiresAt) return null

  const { preview } = report
  if (report.version !== 'partners-hq-preview-1' || preview.version !== 'partners-replay-1' ||
      !valid(preview.asOf) || preview.asOf > now || !Number.isFinite(new Date(preview.asOf).getTime()))
    return null

  // Reconcile only the viewer's subtotal. Never export the full report, order
  // identifiers, hold reasons, other partners, counts or individual timestamps.
  const totals = preview.partners.filter(p => p.partner === access.subject)
  if (totals.length > 1) return null
  const estimateTwd = totals.length ? totals[0].totalTwd : 0
  if (!valid(estimateTwd)) return null
  const blocked = new Set(report.blocked.map(row => row.hqOrder))
  const seen = new Set<string>()
  const assignedElsewhere = new Set(preview.orders.filter(o => o.partner !== access.subject).map(o => o.hqOrder))
  let sum = 0
  for (const order of preview.orders) {
    if (order.partner !== access.subject) continue
    if (seen.has(order.hqOrder) || assignedElsewhere.has(order.hqOrder) ||
        blocked.has(order.hqOrder) || !valid(order.totalTwd))
      return null
    seen.add(order.hqOrder)
    if (order.totalTwd > 0 && (order.reason !== 'TRIAL' || order.attribution !== 'MATCH' ||
        order.detail?.trial?.totalTwd !== order.totalTwd)) return null
    sum += order.totalTwd
  }
  if (sum !== estimateTwd) return null
  return { kind: 'ESTIMATE_ONLY', asOfTaipei: taipei.format(preview.asOf), estimateTwd } as const
}
