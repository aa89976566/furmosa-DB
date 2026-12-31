// Only for the approved, single-bag test on Furmosa Member Dev. Not an OMS importer.
// Identity, invite, click and native test transaction receipt come from the trusted
// preview runner. No part of a return URL or a discount code authorizes a read.
import { randomBytes } from 'node:crypto'
import { attributeOrders, type Invite } from './referral.ts'
import type { createPreviewSigner } from './signed-share.ts'

const shop = 'furmosa-member-dev.myshopify.com'
const product = '10522038304987'
const variant = '51581462708443'
type Signer = ReturnType<typeof createPreviewSigner>
type VerifiedMember = { member: string } | null
type Click = { id: string; buyer: string; at: number; code: string }
export type TestOrderPermit = {
  source: 'shopify-test'
  shop: string
  gateway: 'bogus'
  external: string
  paidAt: number
  refundedAt: number | null
  shippingCents: number
  totalCents: number
  discount: string
  invite: Invite
  click: Click
}

const isDiscount = (s: string) => /^PARTNERSQA768[A-Z0-9]{1,10}$/.test(s)
const time = (n: number) => Number.isSafeInteger(n) && n > 0
// Strictly the Selected: 1 order / Plain CSV transaction history from the
// authenticated development admin. A CSV cannot prove its store of origin.
// The operator must independently select the shop, ID and order number.
export function testTransactions(sourceShop: string, external: string, name: string, raw: string) {
  if (sourceShop !== shop || !/^[1-9]\d{5,20}$/.test(external) || !/^#[1-9]\d{0,14}$/.test(name) ||
      typeof raw !== 'string' || raw.length > 16384) return null
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines.shift() !== 'Order,Name,Kind,Gateway,Created At,Status,Amount,Currency,Card Type,Payment Method' ||
      (lines.length !== 1 && lines.length !== 2)) return null
  const events = new Map<string, number>()
  let totalCents = 0
  for (const line of lines) {
    const row = line.split(',')
    const [order, label, kind, gateway, date, status, amount, currencyCode, card, method] = row
    if (row.length !== 10 || order !== external || label !== name || !['sale', 'refund'].includes(kind) ||
        events.has(kind) || gateway !== 'bogus' || status !== 'success' || card !== 'bogus' || method !== 'card' ||
        !/^\d{1,6}\.\d{2}$/.test(amount) || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}$/.test(date)) return null
    const n = cents({ amount, currencyCode })
    const at = millis(date.slice(0, 10) + 'T' + date.slice(11, 19) + date.slice(20, 23) + ':' + date.slice(23))
    if (n === null || n < 35100 || n > 135100 || (totalCents && totalCents !== n) || !time(at) || at > Date.now()) return null
    totalCents = n
    events.set(kind, at)
  }
  const paidAt = events.get('sale'), refundedAt = events.get('refund') ?? null
  if (!paidAt || (refundedAt !== null && refundedAt < paidAt)) return null
  return { source: 'shopify-test', shop, external, gateway: 'bogus', totalCents, paidAt, refundedAt } as const
}

// The caller must persist the click before returning the cart URL. The opaque
// property is a correlation ID, never proof of customer identity on its own.
export function testCart(signer: Signer, directory: Parameters<Signer['verify']>[0],
  link: string, sharer: VerifiedMember, shopper: VerifiedMember, discount: string, now: number) {
  if (sharer?.member !== 'member-0' || shopper?.member !== 'member-1' || !isDiscount(discount) ||
      !time(now) || directory.tenant !== shop) return null
  const ref = signer.verify(directory, { tenant: shop, kind: 'product', id: product }, link, now)
  if (!ref || ref.member !== sharer.member) return null
  const click = { id: randomBytes(24).toString('base64url'), buyer: shopper.member, at: now, code: ref.code }
  const url = new URL('https://' + shop + '/cart/' + variant + ':1')
  url.searchParams.set('properties', Buffer.from(JSON.stringify({ _partners_click: click.id })).toString('base64url'))
  url.searchParams.set('discount', discount)
  return { href: url.href, click }
}

const document = `query PreviewOrder($filter: String!) {
  customer { id orders(first: 1, query: $filter) {
    pageInfo { hasNextPage } nodes {
      id createdAt edited cancelledAt currencyCode financialStatus
      totalShipping { amount currencyCode } totalRefunded { amount currencyCode }
      lineItems(first: 1) { pageInfo { hasNextPage } nodes {
        productId variantId quantity giftCard price { amount currencyCode }
        customAttributes { key value }
        discountAllocations { allocatedAmount { amount currencyCode }
          discountApplication { ... on DiscountCodeApplication { code } } }
      } }
      transactions { id createdAt kind status transactionAmount { shopMoney { amount currencyCode } } }
      refunds { id totalRefunded { amount currencyCode } }
    }
  } }
}`

type Money = { amount: string; currencyCode: string }
function cents(m: Money) {
  if (m.currencyCode !== 'TWD' || typeof m.amount !== 'string' || !/^\d{1,6}(\.\d{1,2})?$/.test(m.amount)) return null
  const [whole, fraction = ''] = m.amount.split('.')
  return Number(whole + fraction.padEnd(2, '0'))
}
type Tx = { id: string; createdAt: string; status: string; kind: string; transactionAmount: { shopMoney: Money } }
type Connection<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean } }
type Item = {
  productId: string; variantId: string; quantity: number; giftCard: boolean; price: Money
  customAttributes: { key: string; value: string }[]
  discountAllocations: { allocatedAmount: Money; discountApplication: { code?: string } }[]
}
type Customer = { id: string; orders: Connection<{
  id: string; createdAt: string; edited: boolean; cancelledAt: string | null
  currencyCode: string; financialStatus: string; totalShipping: Money; totalRefunded: Money
  lineItems: Connection<Item>; transactions: Tx[]; refunds: { id: string; totalRefunded: Money }[]
}> }
function only<T>(list: T[]): T {
  if (!Array.isArray(list) || list.length !== 1) throw new Error('AMBIGUOUS_EVIDENCE')
  return list[0]
}
function one<T>(page: Connection<T>) {
  if (page.pageInfo.hasNextPage !== false) throw new Error('INCOMPLETE_EVIDENCE')
  return only(page.nodes)
}
function millis(date: string) {
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(date)) return NaN
  const utcDay = Date.parse(date.slice(0, 10) + 'T00:00:00Z')
  if (!Number.isFinite(utcDay) || new Date(utcDay).toISOString().slice(0, 10) !== date.slice(0, 10) ||
      Number(date.slice(11, 13)) >= 24) return NaN
  return Date.parse(date)
}

export async function readTestOrder(p: TestOrderPermit, buyer: string,
  query: (document: string, variables: { filter: string }) => Promise<Customer>) {
  try {
    const { click, invite, paidAt, refundedAt, shippingCents, totalCents, external } = p
    if (p.source !== 'shopify-test' || p.shop !== shop || p.gateway !== 'bogus' ||
        !/^[1-9]\d{5,20}$/.test(external) || !isDiscount(p.discount) ||
        !Number.isSafeInteger(shippingCents) || shippingCents < 0 || shippingCents > 100000 ||
        totalCents !== 35100 + shippingCents || !time(paidAt) || paidAt > Date.now() ||
        (refundedAt !== null && (!time(refundedAt) || refundedAt < paidAt || refundedAt > Date.now())) ||
        click.buyer !== 'member-1' || invite.member !== 'member-0' || !/^[\w-]{32}$/.test(click.id) ||
        !time(click.at) || click.at > paidAt || paidAt - click.at > 7 * 86400000) return null
    const customer = await query(document, { filter: 'id:' + external })
    if (customer.id !== buyer) return null
    const o = one(customer.orders)
    const orderedAt = millis(o.createdAt)
    const reversed = refundedAt !== null
    if (o.id !== 'gid://shopify/Order/' + external || !time(orderedAt) || orderedAt > paidAt + 999 ||
        o.edited !== false || o.cancelledAt !== null || o.currencyCode !== 'TWD' ||
        o.financialStatus !== (reversed ? 'REFUNDED' : 'PAID') || cents(o.totalShipping) !== shippingCents ||
        cents(o.totalRefunded) !== (reversed ? totalCents : 0)) return null
    const item = one(o.lineItems)
    const d = only(item.discountAllocations)
    if (item.productId !== 'gid://shopify/Product/' + product || item.variantId !== 'gid://shopify/ProductVariant/' + variant ||
        item.quantity !== 1 || item.giftCard !== false || cents(item.price) !== 39000 ||
        d.discountApplication.code !== p.discount || cents(d.allocatedAmount) !== 3900 ||
        only(item.customAttributes.filter(a => a.key === '_partners_click')).value !== click.id) return null

    const txs = o.transactions
    if (!Array.isArray(txs) || txs.length !== (reversed ? 2 : 1) ||
        new Set(txs.map(t => t.id)).size !== txs.length ||
        txs.some(t => !t.id || t.status !== 'SUCCESS' || cents(t.transactionAmount.shopMoney) !== totalCents) ||
        !Array.isArray(o.refunds) || o.refunds.length !== (reversed ? 1 : 0)) return null
    // Native transaction CSV carries seconds. Compare the same instant at that resolution.
    const matches = (kind: string, ms: number) =>
      Math.floor(millis(only(txs.filter(t => t.kind === kind)).createdAt) / 1000) === Math.floor(ms / 1000)
    if (!matches('SALE', paidAt) || (reversed && (!matches('REFUND', refundedAt) ||
        !o.refunds[0].id || cents(o.refunds[0].totalRefunded) !== totalCents))) return null
    const [match] = attributeOrders([invite], [{ hqOrder: shop + '/' + external,
      source: 'shopify', buyer: 'member-1', orderedAt, clicks: [click] }])
    if (match.reason !== 'MATCH' || match.partner !== invite.member) return null
    // This verifies the attribution and payment evidence only. A transaction
    // refund does not establish per-item return, delivery, costs or eligibility.
    return { external, member: match.partner, orderedAt, paidAt, refundedAt, merchandiseCents: 35100,
      shippingCents, netCents: reversed ? 0 : totalCents, payable: false, commissionTwd: null } as const
  } catch { return null }
}
