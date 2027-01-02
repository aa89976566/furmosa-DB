// Server only. No routes, ambient Shopify credentials, HQ/POS sessions or role grants.
// The caller supplies an SSO-protected preview and two independently provisioned
// test customer GIDs. Never construct this configuration from an HTTP request.
import { createHash, randomBytes } from 'node:crypto'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { readTestOrder, type TestOrderPermit } from './shopify-order-preview.ts'

const store = 'https://furmosa-member-dev.myshopify.com'
const shop = '86691643611'
const issuer = 'https://shopify.com/authentication/' + shop
const scope = 'openid email customer-account-api:full'
const random = () => randomBytes(32).toString('base64url')
type Config = {
  environment: string
  project: string
  origin: string
  clientId: string
  referrer: string
  buyer: string
}
type Purpose = 'referrer' | 'buyer'
type Flow = { state: string; nonce: string; verifier: string; purpose: Purpose; issuedAt: number; binding: string }
// Atomic, single use, server-side storage bound to a private per-browser session.
// The public state param alone is never a session key.
export type CustomerFlowStore = {
  put(value: Flow): Promise<void>
  take(state: string): Promise<Flow | null>
}

function check(value: unknown): asserts value {
  if (!value) throw new Error('CUSTOMER_PREVIEW_DENIED')
}
function endpoint(value: unknown, path: string) {
  check(value === store + '/authentication/' + path || value === issuer + '/' + path)
  return String(value)
}
export function customerPreview(config: Config, session: CustomerFlowStore, send = fetch) {
  const { environment, project, origin, clientId, referrer, buyer } = config
  const gid = /^gid:\/\/shopify\/Customer\/[1-9]\d{0,20}$/
  check(environment === 'preview' && project === 'prj_GC3a92z7NLlxyrSOIfUXTZsy2Cds' &&
    /^https:\/\/furmosa-partners-(?:dev-)?[a-z0-9]{9}-aa89976566s-projects\.vercel\.app$/.test(origin) &&
    /^[a-f0-9]{32}$/.test(clientId) && gid.test(buyer) && gid.test(referrer) && buyer !== referrer)
  const callback = origin + '/customer-account-api/callback'
  const binding = createHash('sha256').update(JSON.stringify([callback, clientId, referrer, buyer])).digest('hex')

  async function json(url: string, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    headers.set('user-agent', 'Furmosa-Partners-Preview/1')
    const r = await send(url, { ...init, headers, signal: AbortSignal.timeout(8000),
      redirect: 'error', credentials: 'omit', cache: 'no-store' })
    check(r.ok && !r.redirected && r.headers.get('content-type')?.includes('application/json'))
    return await r.json()
  }
  async function discover() {
    const meta = await json(store + '/.well-known/openid-configuration')
    check(meta.issuer === issuer)
    return {
      authorize: endpoint(meta.authorization_endpoint, 'oauth/authorize'),
      token: endpoint(meta.token_endpoint, 'oauth/token'),
      keys: endpoint(meta.jwks_uri, '.well-known/jwks.json'),
    }
  }

  async function begin(purpose: Purpose) {
    try {
      check(purpose === 'buyer' || purpose === 'referrer')
      const url = new URL((await discover()).authorize)
      const state = random(), nonce = random(), verifier = random()
      url.search = new URLSearchParams({ client_id: clientId, response_type: 'code', scope, state,
        redirect_uri: callback, nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url') }).toString()
      await session.put({ state, nonce, verifier, purpose, issuedAt: Date.now(), binding })
      return url.href
    } catch { return null }
  }

  async function finish(raw: string, permit?: TestOrderPermit) {
    try {
      const url = new URL(raw)
      const q = url.searchParams
      check(url.origin + url.pathname === callback && !url.username && !url.password && !url.hash &&
        q.getAll('code').length === 1 && q.getAll('state').length === 1 && !q.has('error') &&
        (!q.has('iss') || (q.getAll('iss').length === 1 && q.get('iss') === issuer)))
      const state = q.get('state')!, code = q.get('code')!
      check(/^[\w-]{43}$/.test(state) && /^[!-~]{1,4096}$/.test(code))
      const tx = await session.take(state)
      check(tx && tx.state === state && tx.binding === binding && (tx.purpose === 'referrer' || tx.purpose === 'buyer') &&
        Number.isSafeInteger(tx.issuedAt) && tx.issuedAt <= Date.now() && Date.now() - tx.issuedAt < 600_000 &&
        (!permit || tx.purpose === 'buyer'))
      const meta = await discover()
      const tokens = await json(meta.token, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: callback,
          code, code_verifier: tx.verifier }) })
      check(typeof tokens.access_token === 'string' && tokens.access_token.length > 0 && tokens.expires_in > 0)
      const { payload } = await jwtVerify(tokens.id_token, createLocalJWKSet(await json(meta.keys)), {
        algorithms: ['RS256', 'ES256'], issuer, audience: clientId, requiredClaims: ['sub', 'iat', 'exp', 'nonce'],
        maxTokenAge: '10m',
      })
      check(payload.aud === clientId && payload.nonce === tx.nonce && !!payload.sub &&
        (payload.azp === undefined || payload.azp === clientId))
      const api = (await json(store + '/.well-known/customer-account-api')).graphql_api
      const prefix = 'https://shopify.com/' + shop + '/account/customer/api/'
      check(typeof api === 'string' && api.startsWith(prefix) && /^20\d\d-(01|04|07|10)\/graphql$/.test(api.slice(prefix.length)))
      const query = async (document: string, variables = {}) => {
        const response = await json(api, { method: 'POST', headers: { authorization: tokens.access_token,
          'content-type': 'application/json' }, body: JSON.stringify({ query: document, variables }) })
        check(response.errors === undefined && response.data?.customer)
        return response.data.customer
      }
      const expected = tx.purpose === 'referrer' ? referrer : buyer
      check((await query('query PreviewIdentity { customer { id } }')).id === expected)
      // No token, customer GID, address, email or provider error escapes this scope.
      const member = tx.purpose === 'referrer' ? 'member-0' : 'member-1'
      if (!permit) return { member, order: null } as const
      const order = await readTestOrder(permit, buyer, query)
      return order ? { member, order } as const : null
    } catch { return null }
  }
  return { begin, finish }
}
