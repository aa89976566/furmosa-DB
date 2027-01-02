// Simulation only. The adapter supplies a validated final referral and exact line
// allocations (discount, shipping subsidy, fees, net costs and cumulative refunds).
// Never guess unallocated amounts. All money inputs are integer TWD cents.
// Times are Unix ms. Taiwan's current UTC+8 has no DST; use elapsed 24h days.
export type TrialLine = {
  id: string
  category: 'own' | 'gift' | 'other' | null
  paid: number | null
  cost: number | null
  fees: number | null
  refunds: readonly { id: string; cents: number }[] | null
}
export type TrialOrder = {
  orderedAt: number
  asOf: number
  referral: 'organic' | 'unknown' | { clickedAt: number; self: boolean | null }
  groupBuy: boolean | null
  // One entry per required parcel. Only confirmed customer receipt counts.
  receipts: readonly (number | null)[]
  lines: readonly TrialLine[]
}

const day = 86400000
const valid = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0

function gate(o: TrialOrder) {
  const r = o.referral
  if (r === 'organic') return 'ORGANIC'
  if (r === 'unknown' || typeof r?.self !== 'boolean' || typeof o.groupBuy !== 'boolean') return 'HOLD_IDENTITY'
  if (r.self || o.groupBuy) return 'EXCLUDED'
  if (!valid(o.asOf) || !valid(o.orderedAt) || !valid(r.clickedAt) ||
      o.asOf < o.orderedAt || r.clickedAt > o.orderedAt) return 'HOLD_TIME'
  if (o.orderedAt - r.clickedAt > 7 * day) return 'EXPIRED'
  if (!o.receipts.length || o.receipts.some(t => !valid(t) || t < o.orderedAt || t > o.asOf))
    return 'HOLD_RECEIPT'
  if (o.receipts.some(t => t !== null && o.asOf - t < 14 * day)) return 'WAIT'
  return null
}

function assess(line: TrialLine) {
  const { paid, cost, fees, refunds } = line
  if (line.category === 'gift' || line.category === 'other') return 'INELIGIBLE'
  if (line.category !== 'own' || !valid(paid) || !valid(cost) || !valid(fees) || !refunds)
    return 'HOLD_DATA'
  // Refund IDs refer to line allocations, not the entire order.
  const seen = new Map<string, number>()
  for (const { id, cents } of refunds) {
    if (!id?.trim() || !valid(cents) || (seen.has(id) && seen.get(id) !== cents))
      return 'HOLD_REFUND'
    seen.set(id, cents)
  }
  let net = paid
  for (const cents of seen.values()) {
    if (cents > net) return 'HOLD_REFUND'
    net -= cents
  }
  if (paid > 0 && net === 0) return 'REFUNDED'
  // 10% of cents, rounded down to whole NT$ per line, without float money math.
  const reward = Number(BigInt(net) / 1000n)
  if (net - cost - fees < reward * 100) return 'LOW_MARGIN'
  return reward
}

export function simulatePartners(o: TrialOrder) {
  const ids = new Set(o.lines.map(l => l.id))
  const blocked = !o.lines.length || ids.size !== o.lines.length || o.lines.some(l => !l.id?.trim())
    ? 'HOLD_LINES' : gate(o)
  const rows = o.lines.map(line => {
    const result = blocked ?? assess(line)
    return { id: line.id, reason: typeof result === 'number' ? 'TRIAL' : result,
      twd: typeof result === 'number' ? result : 0 }
  }).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const totalTwd = rows.reduce((sum, row) => sum + row.twd, 0)
  if (!Number.isSafeInteger(totalTwd)) throw new RangeError('Trial total exceeds safe range')
  return { version: 'trial-1.1-7d-14d-1000bps', blocked, rows, totalTwd }
}
