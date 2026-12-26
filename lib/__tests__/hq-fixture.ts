import type { HqInput } from '../partners/hq.ts'

export const day = 86400000
export const t = Date.parse('2026-12-07T10:00:00+08:00')
export const cutoff = t + 17 * day
export const invites = [{ member: 'A', code: 'FUR001', from: 0, until: null }]
export const click = { id: 'one', at: t - 6 * day, buyer: 'buyer-private', code: 'FUR001' }
export const refund = { id: 'r', cents: 2000, parts: [{ lineId: 'a', cents: 2000 }] }
export function sample(id = 'A'): HqInput {
  return {
    order: { id, externalStore: 'test.invalid', externalOrderId: 'external-1', source: 'shopify',
      orderedAt: new Date(t), deletedAt: null, status: 'completed', paymentStatus: 'paid',
      subtotal: 297, discount: 33, shippingFee: 60, total: 357,
      items: ['a','b'].map(line => ({ id: line, orderId: id, subtotal: 165, isGift: false })) },
    evidence: { hqOrder: id, source: 'shopify', orderedAt: t, buyer: click.buyer, clicks: [click],
      currency: 'TWD', originalPaymentVerified: true, sourceUpdatedAt: t + 3 * day,
      parcels: [{ id: 'p', customerReceivedAt: t + day }, { id: 'q', customerReceivedAt: t + 3 * day }],
      basket: { groupBuy: false, merchandisePaid: 29700, discount: 3300, shippingSubsidy: 0,
        refunds: [], lines: ['a','b'].map(line => ({
          id: line, category: 'own', gross: 16500, cost: 6500, fees: 100,
        })) } },
  }
}
export function lateRefund() {
  const x = sample()
  x.order.paymentStatus = 'partial'
  x.evidence.sourceUpdatedAt = cutoff + day
  x.evidence.basket.refunds = [refund]
  return x
}
