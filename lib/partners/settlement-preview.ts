import { isDeepStrictEqual } from 'node:util'
import { parseTaipeiSettlementMonth } from '../vendor-settlement-period.ts'
import type { reconcileHq } from './hq.ts'
import type { StaffPreviewGrant } from './staff-reconciliation.ts'

// Private draft only. A trusted loader replays the accepted checkout evidence,
// returning one reconciled HQ order per batch, from inception through the
// requested month. The sequence watermark must come from the source, not a
// count of the rows received. Never use a request body as the loader.
export type VerifiedEstimate = {
  tenant: string
  sequence: number
  batch: string
  shop: string
  external: string
  report: ReturnType<typeof reconcileHq>
}
export type SettlementHistory = {
  tenant: string
  through: number
  endExclusive: number
  entries: readonly VerifiedEstimate[]
}
type Movement = {
  order: string
  member: string
  batch: string
  asOf: number
  rule: string
  beforeTwd: number
  changeTwd: number
  afterTwd: number
}
type Balance = { member: string; openingTwd: number; accrualTwd: number; reversalTwd: number; closingTwd: number }

const key = (v: string) => typeof v === 'string' && v.length > 0 && v.trim() === v
const valid = (v: number) => Number.isSafeInteger(v) && v >= 0
const hold = () => ({ status: 'HOLD', payable: false } as const)
const active = (grant: StaffPreviewGrant | null, tenant: string, now: number) =>
  grant?.scope === 'partners:staff-preview' && key(tenant) && grant.tenant === tenant &&
  key(grant.subject) && valid(now) && valid(grant.expiresAt) && grant.expiresAt > now

// Negative deltas reduce the previous estimate. They are never a debit to a
// member's bank account. A missing order or a hold is not a reversal to zero.
function draft(history: SettlementHistory, tenant: string, month: string, start: number, end: number) {
  if (history.tenant !== tenant || history.endExclusive !== end || !valid(history.through)) return hold()
  const bySequence = new Map<number, VerifiedEstimate>()
  const byBatch = new Set<string>()
  for (const entry of history.entries) {
    if (entry.tenant !== tenant || !valid(entry.sequence) || entry.sequence === 0 ||
        entry.sequence > history.through || !key(entry.batch) || !key(entry.shop) || !key(entry.external)) return hold()
    const prior = bySequence.get(entry.sequence)
    if (prior) {
      if (!isDeepStrictEqual(prior, entry)) return hold()
      continue
    }
    if (byBatch.has(entry.batch)) return hold()
    byBatch.add(entry.batch)
    bySequence.set(entry.sequence, entry)
  }
  if (bySequence.size !== history.through) return hold()

  const orders = new Map<string, { member: string; external: string; at: number; source: number; amount: number; ready: boolean }>()
  const owners = new Map<string, string>()
  const balances = new Map<string, Balance>()
  const movements: Movement[] = []
  for (let i = 1; i <= history.through; i++) {
    const { report, batch, shop, external } = bySequence.get(i)!
    const { preview } = report
    if (report.version !== 'partners-hq-preview-1' || preview.version !== 'partners-replay-1' ||
        report.blocked.length || preview.orders.length !== 1 || !valid(preview.asOf) || preview.asOf >= end) return hold()
    const [order] = preview.orders
    const { hqOrder, partner, sourceUpdatedAt, totalTwd, detail } = order
    const trial = detail?.trial
    const waiting = order.reason === 'WAIT'
    if (!key(hqOrder) || !partner || !key(partner) || order.attribution !== 'MATCH' ||
        (!waiting && order.reason !== 'TRIAL') || sourceUpdatedAt === null ||
        !valid(sourceUpdatedAt) || sourceUpdatedAt > preview.asOf || !valid(totalTwd) ||
        preview.totalTwd !== totalTwd || !trial || trial.version !== 'trial-1.1-7d-14d-1000bps' ||
        trial.totalTwd !== totalTwd || detail.totalTwd !== totalTwd ||
        trial.blocked !== (waiting ? 'WAIT' : null) || detail.reason !== trial.blocked ||
        !trial.rows.length || new Set(trial.rows.map(line => line.id)).size !== trial.rows.length ||
        trial.rows.some(line => !key(line.id) || !valid(line.twd) ||
          (line.reason !== 'TRIAL' && line.twd !== 0) || (waiting ? line.reason !== 'WAIT' :
            !['TRIAL','REFUNDED','INELIGIBLE','LOW_MARGIN'].includes(line.reason))) ||
        trial.rows.reduce((sum,line) => sum + line.twd, 0) !== totalTwd ||
        !isDeepStrictEqual(preview.partners, totalTwd ? [{partner, totalTwd}] : [])) return hold()

    const identity = JSON.stringify([shop, external])
    const old = orders.get(hqOrder)
    if ((owners.has(identity) && owners.get(identity) !== hqOrder) ||
        (old && (old.member !== partner || old.external !== identity || old.at >= preview.asOf ||
          old.source > sourceUpdatedAt || (old.ready && waiting) ||
          (old.ready && old.source === sourceUpdatedAt && old.amount !== totalTwd)))) return hold()
    owners.set(identity, hqOrder)
    orders.set(hqOrder, { member: partner, external: identity, at: preview.asOf,
      source: sourceUpdatedAt, amount: totalTwd, ready: !waiting })
    const beforeTwd = old?.amount ?? 0
    const changeTwd = totalTwd - beforeTwd
    const row = balances.get(partner) ?? { member: partner, openingTwd: 0, accrualTwd: 0, reversalTwd: 0, closingTwd: 0 }
    row.closingTwd += changeTwd
    if (preview.asOf < start) row.openingTwd += changeTwd
    else if (changeTwd) {
      if (changeTwd > 0) row.accrualTwd += changeTwd
      else row.reversalTwd -= changeTwd
      movements.push({ order: hqOrder, member: partner, batch, asOf: preview.asOf, rule: trial.version,
        beforeTwd, changeTwd, afterTwd: totalTwd })
    }
    if (![row.openingTwd, row.accrualTwd, row.reversalTwd, row.closingTwd].every(valid)) return hold()
    balances.set(partner, row)
  }
  return { status: 'DRAFT', payable: false, tenant, month, through: history.through,
    movements, balances: [...balances.values()] } as const
}

export async function previewSettlement(grant: StaffPreviewGrant | null, tenant: string, month: string,
  clock: () => number, load: (tenant: string, endExclusive: number) => Promise<SettlementHistory>) {
  const started = clock()
  if (!grant || !active(grant, tenant, started)) return null
  const pinned = { ...grant }
  try {
    const { periodStart, periodEnd } = parseTaipeiSettlementMonth(month)
    const end = periodEnd.getTime()
    if (month.trim() !== month || started < end) return hold()
    const history = await load(tenant, end)
    const now = clock()
    if (now < started || !active(grant, tenant, now) || !isDeepStrictEqual(grant, pinned)) return null
    return draft(history, tenant, month, periodStart.getTime(), end)
  } catch {
    return hold()
  }
}
