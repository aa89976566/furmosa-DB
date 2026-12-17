import { reviewDigest, type ShareCatalog } from './catalog.ts'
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
  now: number, expires: number, load: Options['load'], signer: Signer, template: string) {
  if (!grant || grant.tenant !== tenant || !present(tenant) || !present(grant.subject) ||
      grant.scope !== 'partners:share-own' || !time(now) || !time(grant.expiresAt) ||
      grant.expiresAt <= now) return reply(403, '沒有隔離分享權限')
  let dir: Directory
  try { dir = await load(tenant) } catch { return reply(503, '測試目錄暫時無法讀取') }
  try {
    if (dir.tenant !== tenant) throw new Error('TENANT_MISMATCH')
    const slots = [...template.matchAll(/'(\/(?:products|blogs)\/[^']+)','([0-9a-f]{64})'/g)]
    const marker = /^const shareLinks = .* \/\/ demo-only$/gm
    const note = /<p class="note" id="preview-note">[^]*?<\/p>/g
    if (slots.length !== 2 || new Set(slots.map(r => r[1])).size !== 2 ||
        [...template.matchAll(marker)].length !== 1 || [...template.matchAll(note)].length !== 1)
      throw new Error('INVALID_TEMPLATE')
    const links: string[] = []
    let code: string | null = null
    for (const [,path,digest] of slots) {
      const kind = path.startsWith('/products/') ? 'product' : 'officialArticle'
      const records = dir.catalog.records.filter(r => r.tenant === tenant && r.path === path && r.kind === kind)
      if (records.length !== 1 || reviewDigest(records[0]) !== digest) throw new Error('STALE_CARD')
      const target = records[0]
      const signed = signer.issue(dir,target,grant,now,expires)
      const verified = signed && signer.verify(dir,target,signed,now)
      if (!signed || !verified || verified.member !== grant.subject ||
          !/^[A-Z0-9]{6,24}$/.test(verified.code) || (code && code !== verified.code))
        throw new Error('UNVERIFIED_LINK')
      code = verified.code
      links.push(signed)
    }
    const script = JSON.stringify(links).replace(/</g,'\\u003c')
    const html = template.replace(marker, () => 'const shareLinks = ' + script)
      .replace(note, () => '<p class="note" id="preview-note">已授權合成會員 · ' + code +
        '<br>伺服器已簽章的測試連結；不會開啟正式商城、記錄點擊或發放獎勵。</p>')
    return reply(200,html)
  } catch { return reply(409, '分享證據不一致，已暫緩顯示') }
}

export function startSyntheticMemberSharePreview(options: Options) {
  const { tenant, now, expires, load, signer, template } = options
  return startSyntheticPreviewHttp({
    path: '/partners/member/share', grants: options.grants,
    read: grant => readMemberSharePreview(grant,tenant,now(),expires(),load,signer,template),
  })
}
