// Server-only adapter for an isolated, SSO-protected QA runner. Never mount in HQ
// or POS. The caller verifies the operator independently of the browser request.
// A restart or a different worker loses pending flows and requires a fresh login.
import { createHash, randomBytes } from 'node:crypto'
import { customerPreview, type CustomerFlowStore } from './shopify-customer-preview.ts'
import type { TestOrderPermit } from './shopify-order-preview.ts'

type Flow = Parameters<CustomerFlowStore['put']>[0]
type Config = Parameters<typeof customerPreview>[0]
const cookieName = '__Host-furmosa-partners-qa'
const valid = /^[A-Za-z0-9_-]{43}$/
const ttl = 600_000
const flags = '; Path=/; Secure; HttpOnly; SameSite=Lax'
const headers = {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow',
}
const denied = () => new Response(null, { status: 403, headers })
const key = (operator: string, browser: string, state: string) =>
  createHash('sha256').update(JSON.stringify([operator, browser, state])).digest('hex')

function browserKey(r: Request) {
  const values = (r.headers.get('cookie') || '').split(';').map(v => v.trim())
    .filter(v => v.startsWith(cookieName + '='))
  if (values.length !== 1) return null
  const value = values[0].slice(cookieName.length + 1)
  return valid.test(value) ? value : null
}

// One instance per protected test deployment. No credential persistence,
// client-supplied order selection, or Shopify-derived application privileges.
export function previewLoginHandler(config: Config, permit: TestOrderPermit | null, send = fetch, clock = Date.now) {
  const fixed = { ...config }
  const receipt = structuredClone(permit)
  const pending = new Map<string, Flow>()
  const base = fixed.origin + '/customer-account-api/'
  return async (r: Request, verifiedOperator: string | null): Promise<Response> => {
    try {
      if (!verifiedOperator || !/^[a-zA-Z0-9_-]{1,128}$/.test(verifiedOperator)) return denied()
      const now = clock()
      for (const [k, f] of pending) {
        if (f.issuedAt > now || now - f.issuedAt >= ttl) pending.delete(k)
      }
      const url = new URL(r.url)
      if (url.origin !== fixed.origin || url.username || url.password || url.hash) return denied()
      if (r.method === 'POST' && r.headers.get('origin') === fixed.origin &&
          r.headers.get('sec-fetch-site') === 'same-origin' && !url.search) {
        const purpose = r.url === base + 'buyer' ? 'buyer' : r.url === base + 'referrer' ? 'referrer' : null
        if (!purpose || pending.size >= 16) return denied()
        const browser = randomBytes(32).toString('base64url')
        const client = customerPreview(fixed, {
          async put(f) {
            if (pending.size >= 16) throw Error('BUSY')
            pending.set(key(verifiedOperator, browser, f.state), f)
          },
          async take() { return null },
        }, send)
        const location = await client.begin(purpose)
        if (!location) return denied()
        return new Response(null, { status: 303, headers: {
          ...headers, location, 'set-cookie': cookieName + '=' + browser + '; Max-Age=600' + flags,
        } })
      }
      if (r.method !== 'GET' || url.origin + url.pathname !== base + 'callback') return denied()
      const browser = browserKey(r)
      const state = url.searchParams.get('state')
      if (!browser || !state || !valid.test(state) || url.searchParams.getAll('state').length !== 1) return denied()
      const k = key(verifiedOperator, browser, state)
      const flow = pending.get(k)
      if (!flow) return denied()
      // Consume in this worker before any asynchronous discovery or exchange.
      pending.delete(k)
      let consumed = false
      const client = customerPreview(fixed, {
        async put() { throw Error('UNEXPECTED') },
        async take(value) {
          if (consumed || value !== flow.state) return null
          consumed = true
          return flow
        },
      }, send)
      const order = flow.purpose === 'buyer' && receipt ? receipt : undefined
      const result = await client.finish(r.url, order)
      if (!result || (order && !result.order)) return denied()
      return Response.json({ role: flow.purpose, verified: true, orderMatched: !!result.order, payable: false },
        { headers: { ...headers, 'set-cookie': cookieName + '=; Max-Age=0' + flags } })
    } catch { return denied() }
  }
}
