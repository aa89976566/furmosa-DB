import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { attributeOrders } from '../partners/referral.ts'
import { article, catalog, member } from './share-fixture.ts'

const { tenant } = article
const dir = { tenant, catalog }
const session = { tenant, subject: member, scope: 'partners:share-own', expiresAt: 6 }
const signer = createPreviewSigner(randomBytes(32))
const link = signer.issue(dir, article, session, 5, 50)!
const stopped = [{ ...catalog.invites[0], until: 10 }]

test('only a current own-share session can mint a link for its subject', () => {
  assert.throws(() => createPreviewSigner(randomBytes(31)), /INVALID_PREVIEW_KEY/)
  for (const grant of [null, { ...session, scope: 'partners:read-own' },
    { ...session, tenant: 'else' }, { ...session, subject: 'unknown' }, { ...session, expiresAt: 5 }])
    assert.equal(signer.issue(dir, article, grant, 5, 50), null)
  assert.equal(signer.issue(dir, article, session, 5, 5), null)
  assert.equal(new URL(link).hostname, 'furmosa.invalid')
  assert.ok(!link.includes(member))
  for (const at of [4, 50, NaN]) assert.equal(signer.verify(dir, article, link, at), null)
  for (const at of [5, 6, 49]) assert.equal(signer.verify(dir, article, link, at)?.member, member)
})

test('exact canonical URL, signature, subject, target and live approval required', () => {
  for (const candidate of ['bad', link.split('&sig=')[0], link + '&ref=PARTNER1', link + '#x',
    link.replace('DEMO26','PARTNER1'), link.replace('DEMO26','%44EMO26'), link.replace('exp=50','exp=60'),
    link.replace('senior','junior'), link.replace('invalid','com'), link + '&exp=50',
    link.replace(/.$/, c => c === '1' ? '0' : '1')])
    assert.equal(signer.verify(dir, article, candidate, 10), null)
  assert.equal(createPreviewSigner(randomBytes(32)).verify(dir, article, link, 10), null)
  assert.equal(signer.verify(dir, catalog.records[0], link, 10), null)
  assert.equal(signer.verify({ ...dir, tenant: 'else' }, article, link, 10), null)
  for (const change of [{ invites: stopped }, { invites: [{ ...catalog.invites[0], member: 'other' }] },
    { records: [{ ...article, publication: null }] }, { records: [{ ...article, revision: 2 }] }])
    assert.equal(signer.verify({ tenant, catalog: { ...catalog, ...change } }, article, link, 10), null)
})

test('independent verified buyers start their own seven days, previews without identity earn nothing', () => {
  const week = 7 * 86400000
  function row(hqOrder: string, buyer: string | null, at: number) {
    const { code } = signer.verify(dir, article, link, at)!
    return { hqOrder, source: 'shopify' as const, buyer, orderedAt: week + 9,
      clicks: [{ id: 'click-' + hqOrder, buyer, at, code }] }
  }
  const rows = [row('a','buyer1',8),row('b','buyer2',9),row('c',null,9)]
  assert.deepEqual(attributeOrders(catalog.invites, rows).map(r => r.reason),
    ['NO_VALID_CLICK','MATCH','UNVERIFIED_BUYER'])
  assert.equal(attributeOrders(stopped, [rows[1]])[0].reason, 'NO_VALID_CLICK')
})
