import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readMemberSharePreview, startSyntheticMemberSharePreview } from '../partners/member-share-preview.ts'
import type { ShareCatalog } from '../partners/catalog.ts'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { catalog, article, member } from './share-fixture.ts'

const tenant = article.tenant
const directory = { tenant, catalog }
const template = readFileSync('docs/partners/FURMOSA-Share.html', 'utf8')
const at = 10000
const expiry = at + 100
const linkExpiry = at + 1000
const grant = { tenant, subject: member, scope: 'partners:share-own', expiresAt: expiry }

type Scenario = {
  label: string
  first?: number
  returned: number
  fail?: boolean
  expected: number
  reads: number
  issued: number
}
const cases: Scenario[] = [
  { label: 'lookup completes at session expiry', returned: expiry, expected: 403, reads: 1, issued: 0 },
  { label: 'lookup completes after session expiry', returned: expiry+1, expected: 403, reads: 1, issued: 0 },
  { label: 'lookup fails at session expiry', returned: expiry, fail: true, expected: 403, reads: 1, issued: 0 },
  { label: 'clock moves backwards during lookup', returned: at-1, expected: 403, reads: 1, issued: 0 },
  { label: 'clock becomes invalid during lookup', returned: NaN, expected: 403, reads: 1, issued: 0 },
  { label: 'invalid clock at entry', first: NaN, returned: at, expected: 403, reads: 0, issued: 0 },
  { label: 'valid session and successful directory', returned: at+1, expected: 200, reads: 1, issued: 2 },
  { label: 'valid session and unavailable directory', returned: at+1, fail: true, expected: 503, reads: 1, issued: 0 },
]

for (const scenario of cases) test('share timing: '+scenario.label, async () => {
  const realSigner = createPreviewSigner(randomBytes(32))
  let reads = 0, issued = 0, now = scenario.first ?? at
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    return realSigner.issue(...args)
  } }
  const server = await startSyntheticMemberSharePreview({
    tenant, now: () => now, expires: () => linkExpiry, grants: [grant],
    load: async requested => {
      assert.equal(requested, tenant)
      reads++
      now = scenario.returned
      if (scenario.fail) throw new Error('synthetic read failure')
      return structuredClone(directory)
    }, signer, template,
  })
  try {
    const response = await fetch(server.url, { headers: { Authorization: server.credentials[0] } })
    const body = await response.text()
    assert.equal(response.status, scenario.expected)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(reads, scenario.reads)
    assert.equal(issued, scenario.issued)
    if (response.status === 200) {
      const match = body.match(/^const shareLinks = (\[.*\])$/m)
      assert.ok(match)
      const links: string[] = JSON.parse(match[1])
      assert.equal(links.length, 2)
      const targets = [catalog.records.find(r=>r.kind==='product')!,article]
      for (const [i,url] of links.entries()) {
        assert.equal(new URL(url).hostname, 'furmosa.invalid')
        assert.equal(new URL(url).searchParams.get('iat'), String(scenario.returned))
        assert.equal(realSigner.verify(directory,targets[i],url,scenario.returned)?.member,member)
      }
    } else {
      assert.doesNotMatch(body, /sig=|DEMO26|PARTNER1|synthetic read failure|分享給朋友/)
    }
  } finally { await server.close() }
})

for (const [label, change] of [
  ['subject', { subject: 'another-synthetic-member' }],
  ['tenant', { tenant: 'another-synthetic-tenant' }],
  ['scope', { scope: 'different-synthetic-scope' }],
  ['extended expiry', { expiresAt: expiry + 100 }],
] as const) test('share timing: grant changes '+label, async () => {
  const localGrant = { ...grant }
  const realSigner = createPreviewSigner(randomBytes(32))
  let issued = 0
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    return realSigner.issue(...args)
  } }
  const res = await readMemberSharePreview(localGrant,tenant,()=>at,linkExpiry,
    async () => {
      Object.assign(localGrant,change)
      return structuredClone(directory)
    },signer,template)
  assert.equal(res.status,403)
  assert.equal(issued,0)
  assert.equal(await res.text(),'沒有隔離分享權限')
})

test('share timing: clock throws during directory read', async () => {
  let read = false
  const res = await readMemberSharePreview({...grant},tenant,() => {
    if (read) throw new Error('synthetic clock error')
    return at
  },linkExpiry,async () => {
    read = true
    return structuredClone(directory)
  },createPreviewSigner(randomBytes(32)),template)
  assert.equal(res.status,403)
  assert.equal(await res.text(),'沒有隔離分享權限')
})

test('share timing: expiry during first signature returns no partial page', async () => {
  const realSigner = createPreviewSigner(randomBytes(32))
  let now = at, issued = 0
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    const link = realSigner.issue(...args)
    now = expiry
    return link
  } }
  const res = await readMemberSharePreview({...grant},tenant,()=>now,linkExpiry,
    async () => structuredClone(directory),signer,template)
  assert.equal(res.status,403)
  assert.equal(issued,1)
  assert.equal(await res.text(),'沒有隔離分享權限')
})

test('share timing: invite expires during lookup without signing', async () => {
  const local: {tenant: string; catalog: ShareCatalog} = structuredClone(directory)
  local.catalog.invites[0].until = at+1
  const realSigner = createPreviewSigner(randomBytes(32))
  let now = at, issued = 0
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    return realSigner.issue(...args)
  } }
  const res = await readMemberSharePreview({...grant},tenant,()=>now,linkExpiry,
    async () => { now = at+1; return local },signer,template)
  assert.equal(res.status,409)
  assert.equal(issued,0)
  assert.equal(await res.text(),'分享證據不一致，已暫緩顯示')
})

test('share timing: directory no longer binds invite to requested member', async () => {
  const local: {tenant: string; catalog: ShareCatalog} = structuredClone(directory)
  local.catalog.invites[0].member = 'another-synthetic-member'
  const realSigner = createPreviewSigner(randomBytes(32))
  let issued = 0
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    return realSigner.issue(...args)
  } }
  const res = await readMemberSharePreview({...grant},tenant,()=>at,linkExpiry,
    async () => local,signer,template)
  assert.equal(res.status,409)
  assert.equal(issued,0)
  assert.equal(await res.text(),'分享證據不一致，已暫緩顯示')
})

test('share timing: invite expires during second signature, discard both', async () => {
  const local: {tenant: string; catalog: ShareCatalog} = structuredClone(directory)
  local.catalog.invites[0].until = at+1
  const realSigner = createPreviewSigner(randomBytes(32))
  let now = at, issued = 0
  const signer = { ...realSigner, issue: (...args: Parameters<typeof realSigner.issue>) => {
    issued++
    const link = realSigner.issue(...args)
    if (issued===2) now = at+1
    return link
  } }
  const res = await readMemberSharePreview({...grant},tenant,()=>now,linkExpiry,
    async () => local,signer,template)
  assert.equal(res.status,409)
  assert.equal(issued,2)
  assert.equal(await res.text(),'分享證據不一致，已暫緩顯示')
})
