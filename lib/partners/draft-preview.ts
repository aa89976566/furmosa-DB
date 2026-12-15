import { isDeepStrictEqual } from 'node:util'
import { replayProducts, type ProductEvent } from './product-review.ts'

type Target = Pick<ProductEvent, 'tenant' | 'id'>
type Ready = Extract<ReturnType<ReturnType<typeof replayProducts>['prepareDraft']>, { code: 'READY' }>
type Copy = Omit<Ready, 'code'> & { key: string }
export type DraftEvidence = Omit<Copy, 'status'> & { status: string; ref: string }

// Synthetic only. Workers share a persistent insert-only reservation store.
// Bindings must be unique in both directions. Lookup returns all matching rows.
export type DraftSandbox = {
  current(): { events: readonly ProductEvent[]; asOf: number; grant: ProductEvent['grant'] }
  reserve(key: string, checkedAt: number): Promise<boolean>
  bind(key: string, ref: string): Promise<boolean>
  lookup(key: string): Promise<readonly DraftEvidence[]>
  create(copy: Copy): Promise<void>
}

export async function previewDraft(io: DraftSandbox, { tenant, id }: Target, expected: string) {
  function check({ events, asOf, grant } = io.current()) {
    return replayProducts(events, asOf).prepareDraft({ tenant, id }, expected, grant)
  }
  const snapshot = io.current()
  const initial = check(snapshot)
  if (initial.code !== 'READY') return initial
  const key = JSON.stringify([tenant, id, initial.approvalDigest])
  const { status, revision, approvalDigest, draft } = initial
  const copy = { key, status, revision, approvalDigest, draft }
  const pending = { code: 'PENDING' } as const
  const conflict = { code: 'CONFLICT' } as const
  try {
    // Even an interrupted owner leaves a reservation. Later empty reads
    // cannot prove non-creation. Retries may only reconcile evidence.
    const owner = await io.reserve(key, snapshot.asOf)
    const current = check()
    if (current.code !== 'READY') return current
    let rows = await io.lookup(key)
    const before = check()
    if (before.code !== 'READY') return before
    if (owner && rows.length === 0) {
      try {
        await io.create(structuredClone(copy))
      } catch {
        // Lost response or unknown outcome. Only readback can confirm.
      }
      const after = check()
      if (after.code !== 'READY') return after
      rows = await io.lookup(key)
    }
    const valid = check()
    if (valid.code !== 'READY') return valid
    if (rows.length === 0) return pending
    if (rows.length !== 1) return conflict
    const { ref, ...evidence } = rows[0]
    if (typeof ref !== 'string' || !ref.trim() || ref.trim() !== ref ||
        !isDeepStrictEqual(evidence, copy)) return conflict
    const bound = await io.bind(key, ref)
    const final = check()
    if (final.code !== 'READY') return final
    return bound ? { code: 'VERIFIED', ref } as const : conflict
  } catch {
    return pending
  }
}
