import type { DraftObservation, DraftProbe } from './draft-preview.ts'

// Offline interpretation of captured Admin GraphQL responses only.
// The expected shop and probe are supplied independently by the verified
// test harness. Capture metadata is not an authentication mechanism.
// There is deliberately no API client, transport, write or VERIFIED result.
type Reason = 'BINDING_MISMATCH' | 'INCOMPLETE' | 'SCAN_CHANGED' | 'NOT_SEEN_IN_OBSERVATION'
type Conflict = 'PUBLISHED' | 'STAGED' | 'NON_DRAFT'
export type ShopifyReadback =
  | { code: 'PENDING'; reason: Reason; observations: readonly [] }
  | { code: 'CONFLICT'; reason: Conflict; observations: readonly [DraftObservation] }

type Obj = Record<string, unknown>
type Path = readonly (string | number)[]
type Kind = 'inventory' | 'product'
const asObject = (value: unknown): Obj => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Obj : {}
const array = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : []
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.trim() === value
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
const gid = (value: unknown, type: 'Shop' | 'Product' | 'Publication'): value is string =>
  typeof value === 'string' && new RegExp('^gid://shopify/' + type + '/[1-9][0-9]*$').test(value)
const pending = (reason: Reason): ShopifyReadback => ({ code: 'PENDING', reason, observations: [] })

function sameProbe(expected: DraftProbe, value: unknown) {
  const x = asObject(value)
  return nonempty(expected.key) && nonempty(expected.batch) && gid(expected.ref, 'Product') && integer(expected.checkedAt) &&
    x.key === expected.key && x.batch === expected.batch && x.ref === expected.ref &&
    x.checkedAt === expected.checkedAt
}

// A GraphQL error affects an ancestor/descendant of the indicated field.
// Unknown paths cannot establish attributable positive evidence. Unrelated
// known paths (including publishDate) cannot erase a proved publication.
function selectedPath(path: Path, kind: Kind) {
  const shape: readonly (string | number)[][] = kind === 'product' ? [
    ['shop', 'id'], ['product', 'id'], ['product', 'status'],
    ['product', 'resourcePublicationsV2', 'pageInfo', 'hasNextPage'],
    ['product', 'resourcePublicationsV2', 'pageInfo', 'endCursor'],
    ['product', 'resourcePublicationsV2', 'edges', 0, 'cursor'],
    ['product', 'resourcePublicationsV2', 'edges', 0, 'node', 'publishable', 'id'],
    ['product', 'resourcePublicationsV2', 'edges', 0, 'node', 'publication', 'id'],
    ['product', 'resourcePublicationsV2', 'edges', 0, 'node', 'isPublished'],
    ['product', 'resourcePublicationsV2', 'edges', 0, 'node', 'publishDate'],
  ] : [
    ['shop', 'id'], ['publications', 'pageInfo', 'hasNextPage'], ['publications', 'pageInfo', 'endCursor'],
    ['publications', 'edges', 0, 'cursor'], ['publications', 'edges', 0, 'node', 'id'],
  ]
  return shape.some(field => path.length <= field.length &&
    path.every((part, i) => typeof field[i] === 'number' ? typeof part === 'number' : part === field[i]))
}

function errors(response: Obj, kind: Kind): Path[] | null {
  if (response.errors === undefined) return []
  if (!Array.isArray(response.errors)) return null
  const result: Path[] = []
  for (const error of response.errors) {
    const path = asObject(error).path
    if (!Array.isArray(path) || path.length === 0 || !path.every(p =>
      nonempty(p) || (integer(p) && p >= 0))) return null
    if (!selectedPath(path, kind)) return null
    result.push(path)
  }
  return result
}
function unaffected(paths: Path[] | null, fields: readonly Path[]) {
  return paths !== null && !paths.some(path => fields.some(field =>
    path.slice(0, Math.min(path.length, field.length)).every((part, i) => part === field[i])))
}
function readPage(raw: unknown, kind: Kind, shopId: string, probe: DraftProbe) {
  const page = asObject(raw)
  const request = asObject(page.request)
  const response = asObject(page.response)
  const data = asObject(response.data)
  const product = asObject(data.product)
  const bound = request.kind === kind && asObject(data.shop).id === shopId &&
    (kind === 'inventory' ? request.productId === null : request.productId === probe.ref && product.id === probe.ref)
  const connection = asObject(kind === 'inventory' ? data.publications : product.resourcePublicationsV2)
  return { page, request, product, bound, connection, paths: errors(response, kind) }
}

function positive(raw: unknown, shopId: string, probe: DraftProbe): Conflict | undefined {
  const { bound, paths, product, connection } = readPage(raw, 'product', shopId, probe)
  const identity = [['shop', 'id'], ['product', 'id']]
  if (!bound || !unaffected(paths, identity)) return
  const found = new Set<Conflict>()
  if (typeof product.status === 'string' && ['ACTIVE', 'ARCHIVED', 'UNLISTED'].includes(product.status) &&
      unaffected(paths, [['product', 'status']])) found.add('NON_DRAFT')
  array(connection.edges).forEach((rawEdge, i) => {
    const node = asObject(asObject(rawEdge).node)
    const prefix = ['product', 'resourcePublicationsV2', 'edges', i, 'node']
    if (asObject(node.publishable).id !== probe.ref || !gid(asObject(node.publication).id, 'Publication') ||
        typeof node.isPublished !== 'boolean' || !unaffected(paths, [
          [...prefix, 'publishable', 'id'], [...prefix, 'publication', 'id'], [...prefix, 'isPublished'],
        ])) return
    // Shopify ResourcePublicationV2 is either published or staged.
    // publishDate is nullable and not needed to prove that association.
    found.add(node.isPublished ? 'PUBLISHED' : 'STAGED')
  })
  return found.has('PUBLISHED') ? 'PUBLISHED' : found.has('STAGED') ? 'STAGED' : found.has('NON_DRAFT') ? 'NON_DRAFT' : undefined
}

type Scan = { signature: string; startedAt: number; finishedAt: number; count: number }
function scan(raw: unknown, kind: Kind, shopId: string, probe: DraftProbe, maxAgeMs: number): Scan | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return
  let after: string | null = null
  let startedAt: number | undefined
  let finishedAt: number | undefined
  const ids = new Set<string>()
  const cursors = new Set<string>()
  const signatures: unknown[] = []
  for (let i = 0; i < raw.length; i++) {
    const { page, request, product, bound, connection, paths } = readPage(raw[i], kind, shopId, probe)
    const start = page.startedAt
    const end = page.finishedAt
    if (!bound || paths === null || paths.length || !integer(start) || !integer(end) ||
        start > end || end > probe.checkedAt || start < probe.checkedAt - maxAgeMs ||
        (finishedAt !== undefined && start < finishedAt) ||
        request.after !== after || !integer(request.first) || request.first < 1 || request.first > 250 ||
        request.before !== null || request.last !== null || request.reverse !== false ||
        request.catalogType !== null || request.onlyPublished !== (kind === 'product' ? false : null) ||
        (kind === 'product' && product.status !== 'DRAFT')) return
    startedAt ??= start
    finishedAt = end
    const edges = connection.edges
    const info = asObject(connection.pageInfo)
    if (!Array.isArray(edges) || edges.length > request.first || typeof info.hasNextPage !== 'boolean' ||
        info.hasNextPage !== (i < raw.length - 1) || (info.hasNextPage && edges.length === 0)) return
    // Any publication relation, even malformed, is not absence.
    if (kind === 'product' && edges.length > 0) return
    const pageIds: string[] = []
    const pageCursors: string[] = []
    for (const rawEdge of edges) {
      const edge = asObject(rawEdge)
      const node = asObject(edge.node)
      if (!gid(node.id, 'Publication') || ids.has(node.id) || !nonempty(edge.cursor) || cursors.has(edge.cursor)) return
      ids.add(node.id)
      cursors.add(edge.cursor)
      pageIds.push(node.id)
      pageCursors.push(edge.cursor)
    }
    const last = pageCursors.at(-1) ?? null
    if (info.endCursor !== last) return
    after = last
    signatures.push([pageIds, pageCursors, info.hasNextPage])
  }
  if (startedAt === undefined || finishedAt === undefined) return
  return { signature: JSON.stringify(signatures), startedAt, finishedAt, count: ids.size }
}

/**
 * Capture format: exact probe, confirmed read scopes, two sequential passes.
 * Each pass contains unfiltered publication inventory pages and matching product
 * publication pages, with normalized request arguments and capture time bounds.
 * An observed positive is prioritized before coverage/freshness checks. A quiet
 * result with complete consistent scans is still PENDING: no atomic snapshot
 * or proof of coverage beyond the captured API scope.
 */
export function evaluateShopifyReadback(probe: DraftProbe, expectedShopId: string, raw: unknown, maxAgeMs: number): ShopifyReadback {
  const capture = asObject(raw)
  if (!gid(expectedShopId, 'Shop') || !sameProbe(probe, capture.probe)) return pending('BINDING_MISMATCH')
  const passes = array(capture.passes).map(asObject)
  const found = new Set<Conflict>()
  for (const pass of passes) for (const page of array(pass.product)) {
    const conflict = positive(page, expectedShopId, probe)
    if (conflict) found.add(conflict)
  }
  const reason = found.has('PUBLISHED') ? 'PUBLISHED' : found.has('STAGED') ? 'STAGED' : found.has('NON_DRAFT') ? 'NON_DRAFT' : undefined
  if (reason) return { code: 'CONFLICT', reason, observations: [{
    ...probe, channel: 'shopify-readback',
    published: reason === 'NON_DRAFT' ? null : reason === 'PUBLISHED',
    scheduled: reason === 'NON_DRAFT' ? null : reason === 'STAGED',
    ...(reason === 'NON_DRAFT' ? { conflict: 'NON_DRAFT_STATUS' as const } : {}),
  }] }
  const scopes = array(capture.scopes)
  if (!scopes.includes('read_products') || !scopes.includes('read_publications') ||
      passes.length !== 2 || !integer(probe.checkedAt) || !integer(maxAgeMs) || maxAgeMs < 0 ||
      !Number.isSafeInteger(probe.checkedAt - maxAgeMs)) return pending('INCOMPLETE')
  const scanned: Array<{ inventory: Scan; product: Scan }> = []
  for (const pass of passes) {
    const inventory = scan(pass.inventory, 'inventory', expectedShopId, probe, maxAgeMs)
    const product = scan(pass.product, 'product', expectedShopId, probe, maxAgeMs)
    if (!inventory || !product || inventory.count === 0 || inventory.finishedAt > product.startedAt ||
        (scanned.length > 0 && scanned.at(-1)!.product.finishedAt >= inventory.startedAt)) return pending('INCOMPLETE')
    scanned.push({ inventory, product })
  }
  if (scanned[0].inventory.signature !== scanned[1].inventory.signature ||
      scanned[0].product.signature !== scanned[1].product.signature) return pending('SCAN_CHANGED')
  return pending('NOT_SEEN_IN_OBSERVATION')
}
