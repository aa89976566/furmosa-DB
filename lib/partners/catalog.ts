import { createHash } from 'node:crypto'
import { shareUrl, type Invite } from './referral.ts'

// Offline only. The caller supplies authoritative current records and verified
// principal IDs, never approval or ownership claims from query parameters.
// content is the full canonical reviewed payload, including media references.
export type ReviewSnapshot = {
  tenant: string
  id: string
  kind: 'product' | 'officialArticle'
  revision: number
  submitter: string
  path: string
  content: string
}
export type CatalogRecord = ReviewSnapshot & {
  approval: { digest: string; reviewer: string; at: number } | null
  publication: { digest: string; publisher: string; at: number } | null
}
export type ShareCatalog = {
  owner: string
  // One current row per target, including unpublished edits and withdrawals.
  records: readonly CatalogRecord[]
  invites: readonly Invite[]
}

type Target = Pick<ReviewSnapshot, 'tenant' | 'id' | 'kind'>
const present = (s: string) => typeof s === 'string' && s.length > 0 && s.trim() === s
const timestamp = (n: number) => Number.isSafeInteger(n) && n >= 0

// Fixed field order. This identifies a version, not a credential or signature.
export function reviewDigest(s: ReviewSnapshot) {
  return createHash('sha256').update(JSON.stringify([
    'partners-content-v1', s.tenant, s.id, s.kind, s.revision, s.submitter, s.path, s.content,
  ])).digest('hex')
}

function denied(reason: string) {
  return { reason, url: null } as const
}

export function approvedShare(catalog: ShareCatalog, target: Target, member: string, at: number) {
  if (!timestamp(at) || !present(target.tenant) || !present(target.id)) return denied('INVALID_REQUEST')
  const rows = catalog.records.filter(r => r.tenant === target.tenant &&
    r.id === target.id && r.kind === target.kind)
  if (rows.length !== 1) return denied('AMBIGUOUS_TARGET')
  const [record] = rows
  const { approval, publication, path, kind, submitter, revision, content } = record
  const prefix = kind === 'product' ? '/products/' : kind === 'officialArticle' ? '/blogs/' : null
  if (!prefix || !present(path) || !path.startsWith(prefix) || !present(submitter) ||
      !Number.isSafeInteger(revision) || revision < 1 || typeof content !== 'string' || !content.trim())
    return denied('INVALID_RECORD')
  if (catalog.records.some(r => r !== record && r.path === path && r.publication))
    return denied('AMBIGUOUS_PATH')
  if (!approval || !present(approval.reviewer) || approval.reviewer === submitter ||
      !timestamp(approval.at) || approval.at > at) return denied('NOT_APPROVED')
  if (!publication || !present(publication.publisher) || !timestamp(publication.at) ||
      publication.at < approval.at || publication.at > at) return denied('NOT_PUBLIC')
  if (kind === 'officialArticle' && publication.publisher !== catalog.owner)
    return denied('OWNER_REQUIRED')
  const digest = reviewDigest(record)
  if (digest !== approval.digest || digest !== publication.digest) return denied('STALE_VERSION')

  const base = shareUrl(catalog.invites, member, path, at)
  if (!base) return denied('INVALID_LINK_OR_INVITE')
  const url = new URL(base)
  url.searchParams.set('fm_rev', digest)
  return { reason: 'APPROVED', url: url.href } as const
}

// Recheck against fresh state before accepting share evidence. Only canonical
// URLs generated above qualify here. This does not authenticate a click.
export function currentShareMatches(catalog: ShareCatalog, target: Target, member: string,
  at: number, candidate: string) {
  const { url } = approvedShare(catalog, target, member, at)
  return url !== null && url === candidate
}
