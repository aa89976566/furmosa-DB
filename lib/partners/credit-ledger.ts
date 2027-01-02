// Synthetic replay only. The caller supplies a fresh trusted permission, clock
// and complete account snapshot through asOf. Never accept these from a client.
// No earnings conversion, checkout, expiry policy, persistence or platform API.
type Account = { tenant: string; member: string }
type Access = Account & { scope: 'credit:read-own'; expiresAt: number }
export type CreditEvent = Account & {
  source: 'sandbox-credit'
  id: string
  ref: string // unique business operation, including each partial restoration
  seq: number
  at: number
  currency: 'TWD'
  cents: number
} & ({ kind: 'grant' | 'redeem'; debitRef?: never } | { kind: 'restore'; debitRef: string })

export type CreditSnapshot = Account & {
  asOf: number
  through: number // trusted last sequence at asOf, independent of received rows
  events: readonly CreditEvent[]
}

type Movement = Readonly<{
  day: string
  kind: CreditEvent['kind']
  deltaCents: number
  balanceCents: number
}>
type Reason = 'INVALID_SNAPSHOT' | 'INVALID_EVENT' | 'ID_CONFLICT' | 'HISTORY_GAP' |
  'REF_CONFLICT' | 'TIME_CONFLICT' | 'INSUFFICIENT' | 'UNKNOWN_DEBIT' | 'EXCESS_RESTORE' | 'OVERFLOW'

const day = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
})
const key = (v: string) => typeof v === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(v)
const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 8640000000000000
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const version = 'partners-credit-preview-1'
function hold(reason: Reason) {
  return Object.freeze({ version, status: 'HOLD', reason, balanceCents: null, movements: Object.freeze([]) } as const)
}

const fields = ['tenant', 'member', 'source', 'id', 'ref', 'seq', 'at', 'currency', 'cents', 'kind']
function validEvent(e: CreditEvent, s: CreditSnapshot) {
  if (!e || e.tenant !== s.tenant || e.member !== s.member || e.source !== 'sandbox-credit' ||
      !key(e.id) || !key(e.ref) || !positive(e.seq) || !positive(e.cents) ||
      !validTime(e.at) || e.currency !== 'TWD') return false
  if (e.kind === 'restore' ? !key(e.debitRef) : e.kind !== 'grant' && e.kind !== 'redeem') return false
  const allowed = e.kind === 'restore' ? [...fields, 'debitRef'] : fields
  return Object.keys(e).length === allowed.length && allowed.every(k => Object.hasOwn(e, k))
}

// null denies access. HOLD suppresses even a valid prefix, never a partial balance.
export function previewCredit(access: Access | null, s: CreditSnapshot, now: number) {
  if (!s || access?.scope !== 'credit:read-own' || !key(access.tenant) || !key(access.member) ||
      access.tenant !== s.tenant || access.member !== s.member || !validTime(now) ||
      !validTime(access.expiresAt) || now >= access.expiresAt) return null
  if (!validTime(s.asOf) || s.asOf > now || !Number.isSafeInteger(s.through) ||
      s.through < 0 || !Array.isArray(s.events)) return hold('INVALID_SNAPSHOT')

  const unique = new Map<string, CreditEvent>()
  let conflict = false
  for (const e of s.events) {
    if (!validEvent(e, s)) return hold('INVALID_EVENT')
    const old = unique.get(e.id)
    if (!old) unique.set(e.id, e)
    else if (old.ref !== e.ref || old.seq !== e.seq || old.at !== e.at || old.cents !== e.cents ||
             old.kind !== e.kind || old.debitRef !== e.debitRef) conflict = true
  }
  if (conflict) return hold('ID_CONFLICT')
  const rows = [...unique.values()].sort((a, b) => a.seq - b.seq)
  if (rows.length !== s.through || rows.some((e, i) => e.seq !== i + 1)) return hold('HISTORY_GAP')

  const refs = new Set<string>()
  const remaining = new Map<string, bigint>()
  const movements: Movement[] = []
  let balance = 0n
  let last = 0
  for (const e of rows) {
    if (e.at < last || e.at > s.asOf) return hold('TIME_CONFLICT')
    last = e.at
    if (refs.has(e.ref)) return hold('REF_CONFLICT')
    refs.add(e.ref)
    const amount = BigInt(e.cents)
    if (e.kind === 'redeem') {
      if (amount > balance) return hold('INSUFFICIENT')
      remaining.set(e.ref, amount)
    } else if (e.kind === 'restore') {
      const left = remaining.get(e.debitRef)
      if (left === undefined) return hold('UNKNOWN_DEBIT')
      if (amount > left) return hold('EXCESS_RESTORE')
      remaining.set(e.debitRef, left - amount)
    }
    const delta = e.kind === 'redeem' ? -amount : amount
    balance += delta
    if (balance > BigInt(Number.MAX_SAFE_INTEGER)) return hold('OVERFLOW')
    movements.push(Object.freeze({
      day: day.format(e.at), kind: e.kind, deltaCents: Number(delta), balanceCents: Number(balance),
    }))
  }
  return Object.freeze({
    version, status: 'PREVIEW_ONLY', asOfTaipei: day.format(s.asOf),
    balanceCents: Number(balance), movements: Object.freeze(movements),
  } as const)
}
