import { createHmac, timingSafeEqual } from 'node:crypto'
import { approvedShare, type ReviewSnapshot, type ShareCatalog } from './catalog.ts'

type Target = Pick<ReviewSnapshot, 'tenant' | 'kind' | 'id'>
type Directory = { tenant: string; catalog: ShareCatalog }
type Grant = { tenant: string; scope: string; subject: string; expiresAt: number }
const time = (n: number) => Number.isSafeInteger(n) && n >= 0

// Offline server simulation. Directory, grant, clock and TTL policy come from
// trusted callers. Only the raw link comes from the visitor.
export function createPreviewSigner(secret: Buffer) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) throw new Error('INVALID_PREVIEW_KEY')
  const key = Buffer.from(secret)
  function mac(target: Target, subject: string, unsigned: string) {
    return createHmac('sha256', key).update(JSON.stringify([
      'partners-preview-v1', target.tenant, target.kind, target.id, subject, unsigned,
    ])).digest()
  }

  function canonical(dir: Directory, target: Target, subject: string, now: number,
    issued: number, expires: number) {
    if (dir.tenant !== target.tenant || !time(issued) || !time(now) || !time(expires) ||
        issued > now || now >= expires) return null
    const { url } = approvedShare(dir.catalog, target, subject, now)
    if (!url) return null
    const link = new URL(url)
    link.host = 'furmosa.invalid'
    link.searchParams.set('iat', String(issued))
    link.searchParams.set('exp', String(expires))
    return { url, unsigned: link.href }
  }

  function issue(dir: Directory, target: Target, grant: Grant | null, now: number, expires: number) {
    if (!grant || grant.tenant !== dir.tenant || grant.scope !== 'partners:share-own' ||
        !time(grant.expiresAt) || grant.expiresAt <= now) return null
    const link = canonical(dir, target, grant.subject, now, now, expires)
    if (!link) return null
    return link.unsigned + '&sig=' + mac(target, grant.subject, link.unsigned).toString('hex')
  }

  // This authenticates a reusable link only. No buyer, click or order is inferred.
  function verify(dir: Directory, target: Target, raw: string, now: number) {
    if (typeof raw !== 'string' || !URL.canParse(raw)) return null
    const params = new URL(raw).searchParams
    if (['ref','fm_rev','iat','exp','sig'].some(k => params.getAll(k).length !== 1)) return null
    const sig = params.get('sig')!
    const code = params.get('ref')!
    const invite = dir.catalog.invites.find(i => i.code.trim().toUpperCase() === code)
    if (!invite || !/^[a-f0-9]{64}$/.test(sig)) return null
    const link = canonical(dir, target, invite.member, now, Number(params.get('iat')), Number(params.get('exp')))
    if (!link || raw !== link.unsigned + '&sig=' + sig ||
        !timingSafeEqual(mac(target, invite.member, link.unsigned), Buffer.from(sig, 'hex'))) return null
    return { member: invite.member, code, url: link.url }
  }
  return { issue, verify }
}
