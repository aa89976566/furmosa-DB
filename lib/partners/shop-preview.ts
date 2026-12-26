import { isDeepStrictEqual } from 'node:util'
import { reconcileHq, type HqInput } from './hq.ts'
import type { createPreviewSigner } from './signed-share.ts'

type VerifyLink = ReturnType<typeof createPreviewSigner>['verify']
type Directory = Parameters<VerifyLink>[0]
type Target = Parameters<VerifyLink>[1]

export type PreviewCheckout = {
  eventId: string
  // Only a trusted complete history can establish the absence of a click.
  historyComplete?: boolean
  input: Omit<HqInput, 'evidence'> & { evidence: Omit<HqInput['evidence'], 'clicks'> }
  touch: { id: string; buyer: string; at: number; target: Target; url: string } | null
}

// Test storefront only. The caller supplies synthetic checkout and buyer
// evidence, and a directory snapshot for the batch. No network or writes.
export function rehearseCheckout(directory: Directory, verifyLink: VerifyLink,
  deliveries: readonly PreviewCheckout[], asOf: number) {
  const distinct = new Map<string, PreviewCheckout>()
  const blocked = new Map<string, Set<string>>()
  function hold(order: string, reason: string) {
    const reasons = blocked.get(order) ?? new Set<string>()
    reasons.add(reason)
    blocked.set(order, reasons)
  }

  for (const delivery of deliveries) {
    const { order, evidence } = delivery.input
    if (!delivery.eventId || delivery.eventId.trim() !== delivery.eventId) {
      hold(order.id, 'MISSING_EVENT_ID')
      continue
    }
    const key = JSON.stringify([evidence.source, order.externalStore, delivery.eventId])
    const previous = distinct.get(key)
    if (!previous) distinct.set(key, delivery)
    else if (!isDeepStrictEqual(previous, delivery)) {
      hold(previous.input.order.id, 'CHECKOUT_EVENT_CONFLICT')
      hold(order.id, 'CHECKOUT_EVENT_CONFLICT')
    }
  }

  const inputs: HqInput[] = []
  for (const { input, touch, historyComplete } of distinct.values()) {
    if (blocked.get(input.order.id)?.has('CHECKOUT_EVENT_CONFLICT')) continue
    const { order, evidence } = input
    if (!touch || historyComplete === false) {
      const empty = touch === null && historyComplete === true
      inputs.push({ order, evidence: { ...evidence, clicks: empty ? [] : null } })
      continue
    }
    if (!evidence.buyer || touch.buyer !== evidence.buyer) {
      hold(order.id, 'UNVERIFIED_BUYER')
      continue
    }
    const link = verifyLink(directory, touch.target, touch.url, touch.at)
    if (!link) {
      hold(order.id, 'INVALID_SHARE_LINK')
      continue
    }
    const { id, buyer, at } = touch
    inputs.push({ order, evidence: { ...evidence, clicks: [{ id, buyer, at, code: link.code }] } })
  }

  const result = reconcileHq(directory.catalog.invites,
    inputs.filter(row => !blocked.has(row.order.id)), asOf)
  return {
    ...result,
    blocked: [
      ...result.blocked,
      ...Array.from(blocked, ([hqOrder, reasons]) => ({ hqOrder, reasons: [...reasons].sort() })),
    ].sort((a, b) => a.hqOrder.localeCompare(b.hqOrder)),
  }
}
