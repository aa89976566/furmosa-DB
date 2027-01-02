import { fullyReversed } from './allocate.ts'
import type { Invite } from './referral.ts'
import { replayTrials, type TrialSnapshot } from './replay.ts'

// Offline projection of Order + OrderItem. No raw customer or webhook payloads.
// One complete history per selected HQ order, with independently verified
// source times, buyer/clicks, TWD merchandise paid, costs, fees and refunds.
export type HqInput = {
  order: {
    id: string
    externalStore: string | null
    externalOrderId: string | null
    source: string
    orderedAt: Date
    deletedAt: Date | null
    status: string
    paymentStatus: string
    subtotal: number
    discount: number
    shippingFee: number
    total: number
    items: readonly { id: string; orderId: string; subtotal: number; isGift: boolean }[]
  }
  evidence: Omit<TrialSnapshot, 'basket'> & {
    currency: string
    originalPaymentVerified: boolean
    basket: Omit<TrialSnapshot['basket'], 'receipts'>
    // Complete customer parcel manifest. Store arrival and merchant receipt
    // are not proof of collection. Null means missing or incomplete manifest.
    parcels: readonly { id: string; customerReceivedAt: number | null }[] | null
  }
}

const key = (s: string | null) => !!s && s.trim() === s
const valid = (n: number | null): n is number => n !== null && Number.isSafeInteger(n) && n >= 0

// Read the decimal representation, never round away fractional cents.
function cents(value: number) {
  if (!Number.isFinite(value) || value < 0) return null
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value))
  if (!match) return null
  const amount = Number(match[1] + (match[2] ?? '').padEnd(2, '0'))
  return valid(amount) ? amount : null
}

function convert({ order: o, evidence: e }: HqInput): TrialSnapshot | string {
  const b = e.basket
  if (!key(o.id) || o.id !== e.hqOrder || !key(o.externalStore) || !key(o.externalOrderId) ||
      !['shopify', 'line'].includes(o.source) || (o.source === 'line') !== (o.externalStore === 'line-chat'))
    return 'HOLD_HQ_KEY'
  if (o.deletedAt !== null || !['confirmed', 'packed', 'shipped', 'delivered', 'completed'].includes(o.status)) return 'HOLD_HQ_STATUS'
  if (!valid(e.orderedAt) || o.orderedAt?.getTime() !== e.orderedAt) return 'HOLD_ORIGINAL_TIME'
  // HQ partial can mean partially paid OR partially refunded.
  const verifiedPartial = o.paymentStatus === 'partial' && Array.isArray(b.refunds) &&
    b.refunds.some(r => r?.cents > 0) && valid(b.merchandisePaid) && b.merchandisePaid > 0
  if (e.originalPaymentVerified !== true ||
      !(o.paymentStatus === 'paid' || verifiedPartial || o.paymentStatus === 'refunded'))
    return 'HOLD_PAYMENT'

  const subtotal = cents(o.subtotal)
  const discount = cents(o.discount)
  const freight = cents(o.shippingFee)
  const total = cents(o.total)
  if (e.currency !== 'TWD' || subtotal === null || discount === null || discount !== b.discount ||
      freight === null || total === null || !valid(b.merchandisePaid) ||
      BigInt(total) !== BigInt(b.merchandisePaid) + BigInt(freight)) return 'HOLD_HQ_TOTAL'

  const items = new Map(o.items.map(i => [i.id, i]))
  if (!items.size || items.size !== o.items.length || items.size !== b.lines.length)
    return 'HOLD_HQ_ITEMS'
  let gross = 0n
  for (const line of b.lines) {
    const item = items.get(line.id)
    if (!item || !key(line.id) || item.orderId !== o.id || item.isGift !== (line.category === 'gift') ||
        !valid(line.gross) || cents(item.subtotal) !== line.gross) return 'HOLD_HQ_ITEMS'
    gross += BigInt(line.gross)
    items.delete(line.id)
  }
  // Accept only the verified net Shopify / gross LINE shapes. Other
  // compositions (e.g. unmatched taxes or shipping discounts) need review.
  if (gross !== BigInt(b.merchandisePaid) + BigInt(discount) ||
      BigInt(subtotal) !== (o.source === 'shopify' ? BigInt(b.merchandisePaid) : gross))
    return 'HOLD_HQ_SUBTOTAL'
  // Only fully allocated merchandise can close an estimate. Freight alone
  // never qualifies, and an ambiguous cancellation remains on hold.
  if (o.paymentStatus === 'refunded' && !fullyReversed(b)) return 'HOLD_PAYMENT'
  if (!e.parcels?.length || new Set(e.parcels.map(p => p.id)).size !== e.parcels.length ||
      e.parcels.some(p => !key(p.id))) return 'HOLD_MANIFEST'
  return {
    hqOrder: o.id, orderedAt: e.orderedAt, source: e.source, buyer: e.buyer,
    clicks: e.clicks, sourceUpdatedAt: e.sourceUpdatedAt,
    basket: { ...b, receipts: e.parcels.map(p => p.customerReceivedAt) },
  }
}

// An ambiguous mapping or bad revision quarantines the entire related group,
// never falling back to an older, more profitable version. No writes or IO.
export function reconcileHq(invites: readonly Invite[], inputs: readonly HqInput[], asOf: number) {
  const external = new Map<string, Set<string>>()
  const internal = new Map<string, Set<string>>()
  const issues = new Map<string, Set<string>>()
  function add(map: Map<string, Set<string>>, id: string, value: string) {
    const set = map.get(id) ?? new Set<string>()
    set.add(value)
    map.set(id, set)
  }
  const manifests = new Map<string, Set<string>>()
  const receiptsByRevision = new Map<string, string>()
  const reversed = new Set<string>()
  const bases = new Map<string, Set<string>>()
  const snapshots: TrialSnapshot[] = []
  for (const input of inputs) {
    const { id, externalStore, externalOrderId } = input.order
    const pair = JSON.stringify([externalStore, externalOrderId])
    add(external, pair, id)
    add(internal, id, pair)
    const result = convert(input)
    if (typeof result === 'string') add(issues, id, result)
    else {
      if (input.order.paymentStatus === 'refunded') reversed.add(id)
      const { lines, merchandisePaid, discount } = result.basket
      add(bases, id, JSON.stringify([merchandisePaid, discount,
        lines.map(l => JSON.stringify([l.id, l.gross, l.category])).sort()]))
      const parcels = input.evidence.parcels!
      add(manifests, id, JSON.stringify(parcels.map(p => p.id).sort()))
      // Flattening to receipt times loses parcel identity. Verify bindings
      // before projection, while allowing later revisions to add delivery proof.
      const revision = JSON.stringify([id, result.sourceUpdatedAt])
      const bindings = JSON.stringify(parcels.map(p => JSON.stringify([p.id, p.customerReceivedAt])).sort())
      if (receiptsByRevision.has(revision) && receiptsByRevision.get(revision) !== bindings)
        add(issues, id, 'HOLD_MANIFEST')
      receiptsByRevision.set(revision, bindings)
      snapshots.push(result)
    }
    if (id !== input.evidence.hqOrder) add(issues, input.evidence.hqOrder, 'HOLD_HQ_KEY')
  }
  for (const ids of external.values()) {
    if (ids.size > 1) for (const id of ids) add(issues, id, 'HOLD_MAPPING')
  }
  for (const [id, pairs] of internal) if (pairs.size > 1) add(issues, id, 'HOLD_MAPPING')
  // Don't reopen a fully reversed order by replaying a different gross
  // amount with the same refund IDs. Revision arrival order is immaterial.
  for (const id of reversed) if (bases.get(id)!.size !== 1) add(issues, id, 'HOLD_REFUND_BASIS')
  // A changed parcel set could omit the last undelivered package.
  for (const [id, sets] of manifests) if (sets.size > 1) add(issues, id, 'HOLD_MANIFEST')
  const preview = replayTrials(invites, [snapshots.filter(s => !issues.has(s.hqOrder))], asOf)
  const blocked = [...issues.keys()].sort().map(hqOrder => ({
    hqOrder, reasons: [...issues.get(hqOrder)!].sort(),
  }))
  return { version: 'partners-hq-preview-1', blocked, preview }
}
