import { approvedShare, reviewDigest, type ShareCatalog } from './catalog.ts'
import type { createPreviewSigner } from './signed-share.ts'
import { startSyntheticPreviewHttp } from './loopback-preview-http.ts'

type Signer = ReturnType<typeof createPreviewSigner>
type Grant = NonNullable<Parameters<Signer['issue']>[2]>
type Directory = { tenant: string; catalog: ShareCatalog }
type Options = {
  tenant: string
  now: () => number
  // Synthetic TTL chosen by trusted fixture, not a production promise.
  expires: () => number
  grants: readonly Grant[]
  load: (tenant: string) => Promise<Directory>
  signer: Signer
  template: string
}
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
const reply = (status: number, body: string) => new Response(body, { status, headers })
const time = (n: number) => Number.isSafeInteger(n) && n >= 0
const present = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s

// Render the existing two-card synthetic template, never caller HTML or
// client-chosen member/target. A stale card or lost approval blocks the page
// rather than showing an unsigned demo link in the authenticated mode.
export async function readMemberSharePreview(grant: Grant | null, tenant: string,
  clock: () => number, expires: number, load: Options['load'], signer: Signer, template: string) {
  const denied = () => reply(403, '沒有隔離分享權限')
  const readClock = () => {
    try {
      const now = clock()
      return time(now) ? now : null
    } catch { return null }
  }
  const started = readClock()
  if (!grant || grant.tenant !== tenant || !present(tenant) || !present(grant.subject) ||
      grant.scope !== 'partners:share-own' || started === null || !time(grant.expiresAt) ||
      grant.expiresAt <= started) return denied()
  // The local grant is a trusted synthetic snapshot, not an external
  // session authority. Never switch to a new subject or extended expiry
  // using the directory that was loaded for this request. A replacement
  // session requires a fresh request; this loopback harness has no external
  // session-instance authority and cannot establish revocation elsewhere.
  const pinned = Object.freeze({ tenant: grant.tenant, subject: grant.subject,
    scope: grant.scope, expiresAt: grant.expiresAt })
  let lastObserved = started
  const recheck = () => {
    const now = readClock()
    if (now === null || now < lastObserved || now >= pinned.expiresAt ||
        grant.tenant !== pinned.tenant || grant.subject !== pinned.subject ||
        grant.scope !== pinned.scope || grant.expiresAt !== pinned.expiresAt) return null
    lastObserved = now
    return now
  }
  let dir: Directory
  try { dir = await load(tenant) } catch {
    // Authorization failure takes priority over directory availability.
    return recheck() === null ? denied() : reply(503, '測試目錄暫時無法讀取')
  }
  const loadedAt = recheck()
  if (loadedAt === null) return denied()
  try {
    if (dir.tenant !== tenant) throw new Error('TENANT_MISMATCH')
    const slots = [...template.matchAll(/'(\/(?:products|blogs)\/[^']+)','([0-9a-f]{64})'/g)]
    const marker = /^const shareLinks = .* \/\/ demo-only$/gm
    const note = /<p class="note" id="preview-note">[^]*?<\/p>/g
    if (slots.length !== 2 || new Set(slots.map(r => r[1])).size !== 2 ||
        [...template.matchAll(marker)].length !== 1 || [...template.matchAll(note)].length !== 1)
      throw new Error('INVALID_TEMPLATE')
    const links: string[] = []
    const targets: ShareCatalog['records'][number][] = []
    let code: string | null = null
    for (const [,path,digest] of slots) {
      const kind = path.startsWith('/products/') ? 'product' : 'officialArticle'
      const records = dir.catalog.records.filter(r => r.tenant === tenant && r.path === path && r.kind === kind)
      if (records.length !== 1 || reviewDigest(records[0]) !== digest) throw new Error('STALE_CARD')
      const target = records[0]
      const signingAt = recheck()
      if (signingAt === null) return denied()
      // Reuse the catalog's own invite/approval checks before signing.
      const current = approvedShare(dir.catalog,target,pinned.subject,signingAt).url
      const currentCode = current && new URL(current).searchParams.get('ref')
      if (!currentCode || (code && currentCode !== code)) throw new Error('STALE_INVITE')
      const signed = signer.issue(dir,target,pinned,signingAt,expires)
      const verified = signed && signer.verify(dir,target,signed,signingAt)
      if (!signed || !verified || verified.member !== pinned.subject || verified.code !== currentCode ||
          !/^[A-Z0-9]{6,24}$/.test(verified.code) || (code && code !== verified.code))
        throw new Error('UNVERIFIED_LINK')
      code = verified.code
      links.push(signed)
      targets.push(target)
    }
    const script = JSON.stringify(links).replace(/</g,'\\u003c')
    const html = template.replace(marker, () => 'const shareLinks = ' + script)
      .replace(note, () => '<p class="note" id="preview-note">已授權合成會員 · ' + code +
        '<br>伺服器已簽章的測試連結；不會開啟正式商城、記錄點擊或發放獎勵。</p>')
    const finalAt = recheck()
    if (finalAt === null) return denied()
    if (links.some((link,i) => {
      const confirmed = signer.verify(dir,targets[i],link,finalAt)
      return !confirmed || confirmed.member !== pinned.subject || confirmed.code !== code
    })) throw new Error('STALE_LINK')
    return reply(200,html)
  } catch {
    return recheck() === null ? denied() : reply(409, '分享證據不一致，已暫緩顯示')
  }
}

export function startSyntheticMemberSharePreview(options: Options) {
  const { tenant, now, expires, load, signer, template } = options
  return startSyntheticPreviewHttp({
    path: '/partners/member/share', grants: options.grants,
    read: grant => readMemberSharePreview(grant,tenant,now,expires(),load,signer,template),
  })
}
