import { simulatePartners, type TrialLine, type TrialOrder } from './trial.ts'

// Synthetic whole-basket policy only. Merchandise amounts exclude tax and
// buyer shipping. Never feed an already discounted subtotal as gross.
// All inputs are integer TWD cents. null = unknown, zero = verified zero.
type BasketLine = Pick<TrialLine, 'id' | 'cost' | 'category'> & {
  gross: number | null
  fees: number | null // line-specific costs excluding shared shipping
}
type Refund = {
  id: string
  cents: number
  // One complete event; refunds follow actual items, never guessed by weight.
  parts: readonly { lineId: string; cents: number }[]
}
export type BasketTrial = Omit<TrialOrder, 'lines'> & {
  lines: readonly BasketLine[]
  discount: number | null // shared across all merchandise
  merchandisePaid: number | null // independent control total before refunds
  shippingSubsidy: number | null
  refunds: readonly Refund[] | null
}

const version = 'basket-1-proportional'
const money = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
const key = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const sum = (xs: readonly number[]) => xs.reduce((a, x) => a + BigInt(x), 0n)

// Largest remainder, ties resolved by line ID (inputs already sorted).
function spread(amount: number, weights: number[]) {
  const total = sum(weights)
  if (total === 0n) return amount === 0 ? weights.map(() => 0) : null
  const products = weights.map(w => BigInt(w) * BigInt(amount))
  const shares = products.map(p => Number(p / total))
  const left = Number(BigInt(amount) - sum(shares))
  const rank = products.map((p, i) => ({ i, remainder: p % total }))
  rank.sort((a, b) => a.remainder === b.remainder ? a.i - b.i :
    a.remainder > b.remainder ? -1 : 1)
  for (const { i } of rank.slice(0, left)) shares[i]++
  return shares
}

function hold(reason: 'HOLD_LINES' | 'HOLD_AMOUNTS' | 'HOLD_REFUND' | 'ORGANIC') {
  return { version, reason, totalTwd: 0, allocations: [], trial: null } as const
}

// The HQ payment check and trial must allocate exactly the same net cents.
type MoneyInput = Pick<BasketTrial, 'lines' | 'discount' | 'merchandisePaid' | 'shippingSubsidy' | 'refunds'>
function allocate(input: MoneyInput) {
  const { discount, merchandisePaid, shippingSubsidy, refunds } = input
  const lines = [...input.lines].sort((a, b) => compare(a.id, b.id))
  const ids = new Set(lines.map(l => l.id))
  if (!lines.length || ids.size !== lines.length || lines.some(l => !key(l.id)))
    return hold('HOLD_LINES')
  const gross = lines.map(l => l.gross)
  if (!money(discount) || !money(merchandisePaid) || !money(shippingSubsidy) ||
      !gross.every(money) || sum(gross) !== BigInt(discount) + BigInt(merchandisePaid))
    return hold('HOLD_AMOUNTS')
  const discounts = spread(discount, gross)
  if (!discounts) return hold('HOLD_AMOUNTS')
  const paid = gross.map((v, i) => v - discounts[i])
  // Keep the original shipping burden fixed across refund replays.
  const shipping = spread(shippingSubsidy, paid)
  if (!shipping) return hold('HOLD_AMOUNTS')

  if (!Array.isArray(refunds)) return hold('HOLD_REFUND')
  const seen = new Map<string, string>()
  const byLine = new Map<string, { id: string; cents: number }[]>()
  for (const event of input.refunds ?? []) {
    if (!event || !key(event.id) || !money(event.cents) || !Array.isArray(event.parts) || !event.parts.length)
      return hold('HOLD_REFUND')
    if (event.parts.some((p: {lineId: string}) => !p || !key(p.lineId))) return hold('HOLD_REFUND')
    const parts = [...event.parts].sort((a, b) => compare(a.lineId, b.lineId))
    if (parts.some((p, i) => !ids.has(p.lineId) || !money(p.cents) ||
        p.lineId === parts[i - 1]?.lineId) || sum(parts.map(p => p.cents)) !== BigInt(event.cents))
      return hold('HOLD_REFUND')
    const signature = JSON.stringify(parts.map(p => [p.lineId, p.cents]))
    if (seen.has(event.id)) {
      if (seen.get(event.id) !== signature) return hold('HOLD_REFUND')
      continue
    }
    seen.set(event.id, signature)
    for (const p of parts) {
      const entries = byLine.get(p.lineId) ?? []
      entries.push({ id: event.id, cents: p.cents })
      byLine.set(p.lineId, entries)
    }
  }

  const allocations = lines.map((l, i) => ({
    id: l.id, discount: discounts[i], paid: paid[i], shipping: shipping[i],
    refunded: Number(sum((byLine.get(l.id) ?? []).map(r => r.cents))),
  }))
  if (allocations.some(a => a.refunded > a.paid)) return hold('HOLD_REFUND')
  return { lines, paid, shipping, byLine, allocations }
}

export function fullyReversed(input: MoneyInput) {
  const result = allocate(input)
  return 'lines' in result && (input.merchandisePaid ?? 0) > 0 &&
    result.allocations.every(line => line.paid === line.refunded)
}

export function simulateBasket(input: BasketTrial) {
  if (input.referral === 'organic') return hold('ORGANIC')
  const result = allocate(input)
  if (!('lines' in result)) return result
  const { lines, paid, shipping, byLine, allocations } = result
  const trial = simulatePartners({
    ...input,
    lines: lines.map((l, i) => ({
      id: l.id, category: l.category, cost: l.cost, paid: paid[i],
      fees: money(l.fees) ? l.fees + shipping[i] : null,
      refunds: byLine.get(l.id) ?? [],
    })),
  })
  return { version, reason: trial.blocked, totalTwd: trial.totalTwd, allocations, trial }
}
