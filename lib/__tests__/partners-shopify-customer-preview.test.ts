import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { customerPreview, type CustomerFlowStore } from '../partners/shopify-customer-preview.ts'
import { previewLoginHandler } from '../partners/shopify-session-preview.ts'
import { testCart, testTransactions, type TestOrderPermit } from '../partners/shopify-order-preview.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { reviewDigest } from '../partners/catalog.ts'

const tenant = 'furmosa-member-dev.myshopify.com'
const shop = 'https://' + tenant
const issuer = 'https://shopify.com/authentication/86691643611'
const api = 'https://shopify.com/86691643611/account/customer/api/2026-10/graphql'
const config = { environment: 'preview', project: 'prj_GC3a92z7NLlxyrSOIfUXTZsy2Cds',
  origin: 'https://furmosa-partners-123456789-aa89976566s-projects.vercel.app', clientId: 'a'.repeat(32),
  referrer: 'gid://shopify/Customer/11', buyer: 'gid://shopify/Customer/22' }
const day = 86400000
const t = Math.floor(Date.now() / 1000) * 1000 - 2 * day
const invite = { member: 'member-0', code: 'DEMO768', from: t - 10 * day, until: null }
const discount = 'PARTNERSQA768TEST'
const target = { tenant, kind: 'product' as const, id: '10522038304987',
  revision: 1, path: '/products/test-bag', content: 'QA', submitter: 'shop' }
const digest = reviewDigest(target)
const dir = { tenant, catalog: { owner: 'hq', invites: [invite], records: [{ ...target,
  approval: { digest, reviewer: 'hq', at: t - day }, publication: { digest, publisher: 'hq', at: t - day } }] } }
const signer = createPreviewSigner(randomBytes(32))
const link = signer.issue(dir, target, { tenant, subject: invite.member, scope: 'partners:share-own',
  expiresAt: t + day }, t - 1000, t + day)!
const shopper = { member: 'member-1' }
const cart = testCart(signer, dir, link, invite, shopper, discount, t)!
const permit: TestOrderPermit = { shop: tenant, source: 'shopify-test', gateway: 'bogus', external: '999999',
  paidAt: t + 30000, refundedAt: t + 66000, shippingCents: 6000, totalCents: 41100, invite, click: cart.click, discount }
const iso = (ms: number) => new Date(ms).toISOString()
const money = (amount: string) => ({ amount, currencyCode: 'TWD' })
function record() {
  const item = { productId: 'gid://shopify/Product/10522038304987', variantId: 'gid://shopify/ProductVariant/51581462708443',
    price: money('390.00'), giftCard: false, quantity: 1, customAttributes: [{ key: '_partners_click', value: cart.click.id }],
    discountAllocations: [{ allocatedAmount: money('39'), discountApplication: { code: discount } }] }
  const tx = (kind: string, ms: number) => ({ id: kind, kind, createdAt: iso(ms), status: 'SUCCESS',
    transactionAmount: { shopMoney: money('411.0') } })
  return { id: 'gid://shopify/Order/999999', createdAt: iso(t + 10000), edited: false, cancelledAt: null, currencyCode: 'TWD',
    totalShipping: money('60'), totalRefunded: money('411'), financialStatus: 'REFUNDED', refunds: [{ id: 'r', totalRefunded: money('411') }],
    transactions: [tx('REFUND', permit.refundedAt!), tx('SALE', permit.paidAt)],
    lineItems: { pageInfo: { hasNextPage: false }, nodes: [item] } }
}

const pair = generateKeyPair('ES256')
async function run() {
  const { publicKey, privateKey } = await pair
  const flow = new Map<string, Parameters<CustomerFlowStore['put']>[0]>()
  const session: CustomerFlowStore = {
    async put(value) { flow.set(value.state, value) },
    async take(state) { const result = flow.get(state); flow.delete(state); return result ?? null },
  }
  const mock = { who: config.buyer, buyer: config.buyer, order: record(), more: false, partial: false,
    iss: issuer, aud: config.clientId, nonce: '', state: '', challenge: '', tokenCalls: 0, orderCalls: 0,
    pkce: false, identityCalls: 0, jwks: issuer + '/.well-known/jwks.json', api, filter: '', doc: '', unknown: false }
  const send: typeof fetch = async (input, init) => {
    const url = String(input)
    if (init?.redirect !== 'error' || init.cache !== 'no-store' || init.credentials !== 'omit') throw Error('unsafe')
    if (url === shop + '/.well-known/openid-configuration') return Response.json({ issuer, jwks_uri: mock.jwks,
      authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token' })
    if (url === issuer + '/oauth/token') {
      mock.tokenCalls++
      const form = init.body as URLSearchParams
      mock.pkce = createHash('sha256').update(form.get('code_verifier')!).digest('base64url') === mock.challenge &&
        form.get('redirect_uri') === config.origin + '/customer-account-api/callback' && form.get('code') === 'single-use'
      const token = await new SignJWT({ nonce: mock.nonce }).setProtectedHeader({ alg: 'ES256', kid: 'preview' })
        .setAudience(mock.aud).setSubject('customer').setIssuer(mock.iss).setIssuedAt().setExpirationTime('1m').sign(privateKey)
      return Response.json({ access_token: 'test-only', id_token: token, expires_in: 60 })
    }
    if (url === issuer + '/.well-known/jwks.json') return Response.json({ keys: [{ ...await exportJWK(publicKey), kid: 'preview' }] })
    if (url === shop + '/.well-known/customer-account-api') return Response.json({ graphql_api: mock.api })
    if (url !== api) { mock.unknown = true; throw Error('unexpected') }
    if (new Headers(init.headers).get('authorization') !== 'test-only') throw Error('missing token')
    const { query, variables } = JSON.parse(String(init.body))
    if (query.includes('PreviewIdentity')) { mock.identityCalls++; return Response.json({ data: { customer: { id: mock.who } } }) }
    mock.orderCalls++
    mock.filter = variables.filter
    mock.doc = query
    return Response.json({ ...(mock.partial ? { errors: [{ message: 'partial' }] } : {}),
      data: { customer: { id: mock.buyer, orders: { pageInfo: { hasNextPage: mock.more }, nodes: [mock.order] } } } })
  }
  const client = customerPreview(config, session, send)
  async function begin(purpose: 'referrer' | 'buyer' = 'buyer') {
    const auth = new URL((await client.begin(purpose))!)
    assert.equal(auth.origin + auth.pathname, issuer + '/oauth/authorize')
    const q = auth.searchParams
    assert.equal(q.get('code_challenge_method'), 'S256')
    mock.nonce = q.get('nonce')!
    mock.challenge = q.get('code_challenge')!
    mock.state = q.get('state')!
    return q.get('redirect_uri') + '?code=single-use&state=' + mock.state
  }
  return { client, mock, begin, flow, send }
}

test('customer callback binds distinct test members to one-time state and PKCE without exporting credentials', async () => {
  const { client, mock, begin } = await run()
  mock.who = config.referrer
  const url = await begin('referrer')
  const results = await Promise.all([client.finish(url), client.finish(url)])
  assert.deepEqual(results.filter(Boolean), [{ member: 'member-0', order: null }])
  assert.equal(mock.tokenCalls, 1)
  assert.ok(mock.pkce)
  mock.who = config.buyer
  assert.deepEqual(await client.finish(await begin()), { member: 'member-1', order: null })
  assert.equal(mock.orderCalls, 0)
})

test('denies production, wrong project, untrusted origin and equal test IDs before discovery', () => {
  for (const change of [{ environment: 'production' }, { project: 'other' }, { origin: config.origin + '.invalid' },
    { buyer: config.referrer }, { buyer: 'member-1' }, { clientId: '' }]) {
    assert.throws(() => customerPreview({ ...config, ...change }, {} as CustomerFlowStore), /DENIED/)
  }
})

test('wrong host/state, expired session, duplicate parameters, provider error and referrer order read never exchange', async () => {
  const { client, mock, begin, flow } = await run()
  const url = await begin()
  for (const raw of [url + '&code=2', url + '&state=2', url + '&error=denied', url + '&iss=other',
    url.replace(config.origin, 'https://other.invalid'), url.replace(mock.state, 'X'.repeat(43))]) {
    assert.equal(await client.finish(raw), null)
  }
  flow.get(mock.state)!.issuedAt -= 600000
  assert.equal(await client.finish(url), null)
  assert.equal(await client.finish(await begin('referrer'), permit), null)
  assert.equal(mock.tokenCalls, 0)
})

test('wrong nonce, audience, issuer, key host, API shop or test identity cannot request orders', async () => {
  for (const delta of [{ nonce: 'unrelated' }, { iss: issuer + '7' }, { aud: 'other' }, { who: config.referrer },
    { jwks: 'https://invalid.invalid/keys' }, { api: api.replace('86691643611', '000') }]) {
    const { client, mock, begin } = await run()
    const url = await begin()
    Object.assign(mock, delta)
    assert.equal(await client.finish(url, permit), null)
    assert.equal(mock.unknown, false)
    assert.equal(mock.orderCalls, 0)
  }
})

test('signed click only leads to test cart, no customer details, invite or reusable signature in checkout', () => {
  const u = new URL(cart.href)
  assert.equal(u.origin + u.pathname, shop + '/cart/51581462708443:1')
  assert.equal(u.searchParams.get('discount'), discount)
  assert.deepEqual(JSON.parse(Buffer.from(u.searchParams.get('properties')!, 'base64url').toString()), { _partners_click: cart.click.id })
  assert.doesNotMatch(u.href, /member-[01]|DEMO768|sig=|gid:/)
  assert.equal(testCart(signer, dir, link, invite, invite, discount, t), null)
  assert.equal(testCart(signer, dir, link, null, shopper, discount, t), null)
  assert.equal(testCart(signer, dir, link + 'a', invite, shopper, discount, t), null)
  assert.equal(testCart(signer, dir, link, invite, shopper, discount, t + day), null)
})

test('same buyer, click, item, discount, exact native sale/refund and freight; no earnings from payment alone', async () => {
  const { client, mock, begin } = await run()
  const result = await client.finish(await begin(), permit)
  assert.deepEqual(result, { member: 'member-1', order: { external: permit.external, member: 'member-0', orderedAt: t + 10000,
    paidAt: permit.paidAt, refundedAt: permit.refundedAt, merchandiseCents: 35100, shippingCents: 6000, netCents: 0,
    payable: false, commissionTwd: null } })
  assert.equal(mock.filter, 'id:999999')
  assert.doesNotMatch(mock.doc, /address|phone|email|paymentDetails|mutation/i)
  mock.order.transactions.shift()
  mock.order.refunds = []
  mock.order.financialStatus = 'PAID'
  mock.order.totalRefunded = money('0')
  const sale = await client.finish(await begin(), { ...permit, refundedAt: null })
  assert.equal(sale?.order?.netCents, 41100)
  assert.equal(sale?.order?.commissionTwd, null)
})

test('no read outside dev scope or without a matching independently supplied transaction permit', async () => {
  const { client, mock, begin } = await run()
  for (const patch of [{ shop: 'other' }, { external: '999999 OR 1' }, { totalCents: 35100 },
    { click: { ...permit.click, buyer: invite.member } }, { refundedAt: t }, { click: { ...permit.click, at: t - 8 * day } }]) {
    assert.equal(await client.finish(await begin(), { ...permit, ...patch }), null)
  }
  assert.equal(mock.orderCalls, 0)
})

test('held when account, checkout evidence, payment, refund or completeness differs', async () => {
  const { client, mock, begin } = await run()
  for (const alter of [
    () => { mock.buyer = config.referrer }, () => { mock.partial = true }, () => { mock.more = true },
    () => { mock.order.edited = true }, () => { mock.order.id += '2' },
    () => { mock.order.lineItems.nodes[0].customAttributes = [] },
    () => { mock.order.lineItems.nodes[0].customAttributes[0].value += 'a' },
    () => { mock.order.lineItems.nodes[0].variantId += '0' },
    () => { mock.order.lineItems.nodes[0].discountAllocations[0].discountApplication.code = 'other' },
    () => { mock.order.lineItems.nodes[0].price = money('390.001') },
    () => { mock.order.transactions[0].createdAt = iso(t + 75000) },
    () => { mock.order.transactions[0].status = 'PENDING' },
    () => { mock.order.transactions[0].id = mock.order.transactions[1].id },
    () => { mock.order.transactions[0].transactionAmount.shopMoney = money('410') },
    () => { mock.order.refunds[0].totalRefunded = money('410') },
    () => { mock.order.totalShipping.currencyCode = 'USD' },
    () => { mock.order.createdAt = iso(t - 1000) },
  ]) {
    Object.assign(mock, { order: record(), buyer: config.buyer, partial: false, more: false })
    alter()
    assert.equal(await client.finish(await begin(), permit), null, String(alter))
  }
})

test('native single-order transaction CSV accepts only matching dev card events to the second', () => {
  const header = 'Order,Name,Kind,Gateway,Created At,Status,Amount,Currency,Card Type,Payment Method'
  const sale = '999999,#999,sale,bogus,2025-01-01 08:00:00 +0800,success,351.00,TWD,bogus,card'
  const refund = '999999,#999,refund,bogus,2025-01-01 00:00:33 +0000,success,351.00,TWD,bogus,card'
  const parse = (...rows: string[]) => testTransactions(tenant, '999999', '#999', [header, ...rows, ''].join('\r\n'))
  const evidence = parse(refund, sale)!
  assert.equal(evidence.refundedAt! - evidence.paidAt, 33000)
  assert.equal(evidence.totalCents, 35100)
  assert.equal(parse(sale)?.refundedAt, null)
  for (const bad of [refund.replace('351.00', '351.01'), refund.replace('TWD', 'USD'), refund.replace('success', 'pending'),
    refund.replace('bogus', 'other'), refund.replace('#999', '#998'), refund.replace('2025', '2024'),
    refund.replace('01-01', '02-30'), refund + ',other', sale]) {
    assert.equal(parse(sale, bad), null)
  }
  assert.equal(parse(refund), null)
  assert.equal(parse(sale, refund, refund), null)
  assert.equal(testTransactions('other', '999999', '#999', header + '\n' + sale), null)
})

const endpoint = config.origin + '/customer-account-api/'
const startRequest = (role: string, origin = config.origin, site = 'same-origin') =>
  new Request(endpoint + role, { method: 'POST', headers: { origin, 'sec-fetch-site': site } })
async function privateRunner(role = 'buyer', clock = Date.now) {
  const { send, mock } = await run()
  const handle = previewLoginHandler(config, permit, send, clock)
  const login = await handle(startRequest(role), 'staff-a')
  assert.equal(login.status, 303)
  const cookie = login.headers.get('set-cookie')!
  assert.match(cookie, /^__Host-furmosa-partners-qa=[\w-]{43}; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/)
  const auth = new URL(login.headers.get('location')!)
  const q = auth.searchParams
  mock.nonce = q.get('nonce')!
  mock.challenge = q.get('code_challenge')!
  const back = endpoint + 'callback?code=single-use&state=' + q.get('state')
  const browser = cookie.split(';')[0]
  const request = (c = browser, url = back) => new Request(url, { headers: { cookie: c } })
  return { handle, browser, request, back, mock, send }
}

test('private preview requires verified operator plus exact deployment, origin, site, method and role', async () => {
  let calls = 0
  const deny: typeof fetch = async () => { calls++; throw Error('no outbound call') }
  const handle = previewLoginHandler(config, permit, deny)
  for (const r of [new Request(endpoint + 'buyer'), startRequest('buyer?external=5'), startRequest('staff'),
    startRequest('referrer', 'https://other.invalid'), startRequest('buyer', config.origin, 'cross-site'),
    new Request('https://other.invalid/customer-account-api/buyer', { method: 'POST' })]) {
    assert.equal((await handle(r, 'staff-a')).status, 403)
  }
  assert.equal((await handle(startRequest('buyer'), null)).status, 403)
  const live = previewLoginHandler({ ...config, environment: 'production' }, permit, deny)
  assert.equal((await live(startRequest('buyer'), 'staff-a')).status, 403)
  assert.equal(calls, 0)
})

test('callback binds operator and browser, fails closed on worker loss, and consumes concurrent returns once', async () => {
  const { handle, browser, request, mock, send } = await privateRunner()
  const another = await privateRunner()
  for (const c of ['', another.browser, browser + '; ' + browser]) {
    assert.equal((await handle(request(c), 'staff-a')).status, 403)
  }
  assert.equal((await handle(request(), 'staff-b')).status, 403)
  assert.equal((await previewLoginHandler(config, permit, send)(request(), 'staff-a')).status, 403)
  assert.equal(mock.tokenCalls, 0)
  const two = await Promise.all([handle(request(), 'staff-a'), handle(request(), 'staff-a')])
  assert.deepEqual(two.map(r => r.status).sort(), [200, 403])
  const ok = two.find(r => r.ok)!
  assert.match(ok.headers.get('cache-control')!, /no-store/)
  assert.match(ok.headers.get('set-cookie')!, /Max-Age=0/)
  assert.equal(ok.headers.get('referrer-policy'), 'no-referrer')
  assert.deepEqual(await ok.json(), { role: 'buyer', verified: true, orderMatched: true, payable: false })
  assert.equal(mock.tokenCalls, 1)
  assert.equal(mock.orderCalls, 1)
})

test('referrer can never select an order, expired sessions and denied returns cannot be replayed', async () => {
  const { handle, mock, request, browser, back } = await privateRunner('referrer')
  mock.who = config.referrer
  const result = await handle(request(browser, back + '&external=999999'), 'staff-a')
  assert.deepEqual(await result.json(), { role: 'referrer', verified: true, orderMatched: false, payable: false })
  assert.equal(mock.orderCalls, 0)
  const denied = await privateRunner()
  assert.equal((await denied.handle(denied.request(denied.browser, denied.back + '&error=denied'), 'staff-a')).status, 403)
  assert.equal((await denied.handle(denied.request(), 'staff-a')).status, 403)
  assert.equal(denied.mock.tokenCalls, 0)
  let offset = 0
  const expired = await privateRunner('buyer', () => Date.now() + offset)
  offset = 600000
  assert.equal((await expired.handle(expired.request(), 'staff-a')).status, 403)
  assert.equal(expired.mock.tokenCalls, 0)
})
