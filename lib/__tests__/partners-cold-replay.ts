// Test-only reader of accepted, normalized synthetic evidence. No production
// adapter, real credentials or raw signed URL is persisted or replayed here.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { PGlite } from '@electric-sql/pglite'
import { reconcileHq, type HqInput } from '../partners/hq.ts'
import type { PreviewCheckout } from '../partners/shop-preview.ts'
import type { Invite } from '../partners/referral.ts'
import { isDeepStrictEqual } from 'node:util'
import { StaffEvidenceInconsistent, type StaffEstimateHistory } from '../partners/staff-reconciliation.ts'

export function canonicalDigest(value: unknown) {
  const json = JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  return createHash('sha256').update(json).digest('hex')
}

// Fingerprint the exact offline calculation sources used for this test. This
// does not implement a production rule registry or authenticate the repository.
export const engineDigest = () => canonicalDigest(['hq','replay','referral','allocate','trial'].map(name=>
  [name,createHash('sha256').update(readFileSync(new URL('../partners/'+name+'.ts',import.meta.url))).digest('hex')]))

type Body = {
  input: Omit<HqInput, 'order'> & { order: Omit<HqInput['order'], 'orderedAt'|'deletedAt'> & {
    orderedAt: string; deletedAt: null
  } }
  share: { target: string; revision: string; copiedDigest: string }
}

// Called only AFTER the original synthetic server-side verification, before
// committing the batch. Retain the accepted projection and the exact copied
// link's fingerprint, not its URL or signing key. Buyer values here are fixture
// pseudonyms only; this is not a storage design for real identities.
export function acceptedBody(event: PreviewCheckout, code: string, revision: string, copiedDigest: string): Body {
  assert.ok(event.touch && event.input.order.deletedAt === null)
  const { id, buyer, at, target } = event.touch
  return {
    input: { order: { ...event.input.order, orderedAt: event.input.order.orderedAt.toISOString(), deletedAt: null },
      evidence: { ...event.input.evidence, clicks: [{ id, buyer, at, code }] } },
    share: { target: target.id, revision, copiedDigest },
  }
}

// Wrap only our own deterministic readback predicates. Do not convert a
// database exception or a generic assertion from the driver into evidence
// inconsistency. No raw detail becomes part of the diagnostic.
function evidenceOk(value: unknown): asserts value {
  if (!value) throw new StaffEvidenceInconsistent()
}
function evidenceEqual(actual: unknown, expected: unknown) {
  evidenceOk(Object.is(actual,expected))
}
function evidenceDeepEqual(actual: unknown, expected: unknown) {
  evidenceOk(isDeepStrictEqual(actual,expected))
}

const hash = (x: string) => /^[a-f0-9]{64}$/.test(x)
const numeric = (x: string) => {
  const n = Number(x)
  evidenceOk(Number.isSafeInteger(n) && n >= 0 && String(n) === x)
  return n
}
const orderInvites = (invites: readonly Invite[]) => [...invites].sort((a,b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0)
export const directoryDigest = (invites: readonly Invite[]) => canonicalDigest(orderInvites(invites))

// Rebuild every stored version, including earlier WAIT and refund allocations,
// from a single read-only snapshot. An inconsistency anywhere in this fixture's
// history refuses both projections; stored amount is never a fallback.
export async function readColdSnapshot(db: PGlite, tenant: string, asOf: number) {
  return db.transaction(async tx => {
    await tx.exec('set transaction isolation level repeatable read read only')
    evidenceDeepEqual((await tx.query('select id from sandbox_guard')).rows, [{id:'partners-synthetic-1'}])
    const inviteRows = await tx.query<{member:string;code:string;from:string;until:string|null}>(`select subject as member,code,
      from_at::text as "from",until_at::text as "until" from invite where tenant=$1`,[tenant])
    const invites = inviteRows.rows.map(r => ({...r,from:numeric(r.from),until:r.until===null?null:numeric(r.until)}))
    evidenceOk(invites.length>0)
    const binding = (await tx.query<{hq:string;shop:string;external_id:string;code:string;target:string;revision:string;subject:string}>(`
      select a.hq,a.shop,a.external_id,a.code,a.target,a.revision,i.subject
      from attribution a join invite i using (tenant,code) join registration r using (tenant,code,target,revision)
      where a.tenant=$1`,[tenant])).rows
    // This acceptance harness deliberately supports one synthetic HQ order.
    evidenceEqual(binding.length,1)
    const [bound] = binding
    const all = (await tx.query<{source:string;shop:string;event_id:string;hq:string;source_at:string;digest:string;body_digest:string;body:Body}>(`
      select source,shop,event_id,hq,source_at::text,digest,body_digest,body from checkout_proof where tenant=$1`,[tenant])).rows
    evidenceOk(all.length>0)
    const byProof = new Map<string,{input:HqInput; bodyDigest:string}>()
    const copied = new Set<string>()
    for (const row of all) {
      evidenceOk(hash(row.digest) && hash(row.body_digest) && canonicalDigest(row.body)===row.body_digest)
      const { input,share }=row.body
      evidenceEqual(row.hq,bound.hq)
      evidenceDeepEqual([input.order.id,input.order.externalStore,input.order.externalOrderId,input.evidence.hqOrder,input.evidence.source,input.evidence.sourceUpdatedAt],
        [bound.hq,bound.shop,bound.external_id,bound.hq,row.source,numeric(row.source_at)])
      evidenceEqual(row.shop,bound.shop)
      evidenceOk(row.event_id && hash(share.copiedDigest))
      copied.add(share.copiedDigest)
      evidenceDeepEqual([share.target,share.revision],[bound.target,bound.revision])
      evidenceOk(input.evidence.clicks?.length===1 && input.evidence.clicks[0].code===bound.code && input.evidence.clicks[0].buyer===input.evidence.buyer)
      const orderedAt = new Date(input.order.orderedAt)
      evidenceOk(Number.isFinite(orderedAt.getTime()))
      evidenceEqual(orderedAt.toISOString(),input.order.orderedAt)
      evidenceEqual(input.order.deletedAt,null)
      const proof = JSON.stringify([row.source,row.shop,row.event_id,numeric(row.source_at),row.digest])
      evidenceOk(!byProof.has(proof))
      byProof.set(proof,{input:{...input,order:{...input.order,orderedAt}},bodyDigest:row.body_digest})
    }
    evidenceEqual(copied.size,1)
    const batches = (await tx.query<{batch_id:string;hq:string;as_of:string;rule:string;proofs:string[]}>(`
      select batch_id,hq,as_of::text,rule,proofs from estimate_batch where tenant=$1 order by as_of`,[tenant])).rows
    const manifests = (await tx.query<{batch_id:string;directory_digest:string;engine_digest:string;report_digest:string;body_proofs:string[]}>(`
      select batch_id,directory_digest,engine_digest,report_digest,body_proofs from replay_manifest where tenant=$1`,[tenant])).rows
    const estimates = (await tx.query<{
      tenant:string;hqOrder:string;asOf:string;sourceUpdatedAt:string;rule:string;amount:number;refunds:Record<string,string>
    }>(`select tenant,hq as "hqOrder",as_of::text as "asOf",source_at::text as "sourceUpdatedAt",rule,amount,refunds
      from estimate where tenant=$1 order by as_of`,[tenant])).rows
    evidenceOk(batches.length>0 && batches.length===estimates.length && estimates.length===manifests.length)
    const byBatch = new Map(manifests.map(m=>[m.batch_id,m]))
    const used = new Set<string>()
    const history:StaffEstimateHistory[]=[]
    const engine=engineDigest()
    let selected:ReturnType<typeof reconcileHq>|undefined
    let previousAsOf=-1
    let previousRefunds:Record<string,string>={}
    for (const [i,batch] of batches.entries()) {
      const manifest=byBatch.get(batch.batch_id)
      const saved=estimates[i]
      evidenceOk(manifest && hash(manifest.report_digest) && directoryDigest(invites)===manifest.directory_digest && engine===manifest.engine_digest)
      const at=numeric(batch.as_of)
      evidenceOk(at>previousAsOf)
      previousAsOf=at
      evidenceDeepEqual([batch.hq,batch.as_of,batch.rule],[saved.hqOrder,saved.asOf,saved.rule])
      evidenceEqual(batch.hq,bound.hq)
      evidenceOk(Array.isArray(batch.proofs) && batch.proofs.length && new Set(batch.proofs).size===batch.proofs.length)
      const bodyProofs:string[]=[]
      const inputs=batch.proofs.map(proof=>{
        const row=byProof.get(proof)
        evidenceOk(row)
        used.add(proof)
        bodyProofs.push(JSON.stringify([proof,row.bodyDigest]))
        return row.input
      })
      evidenceDeepEqual([...bodyProofs].sort(),manifest.body_proofs)
      // This is the explicitly complete two-source synthetic fixture; the
      // manifest cannot establish real-world channel completeness.
      evidenceDeepEqual([...new Set(inputs.map(r=>r.evidence.source))].sort(),['line','shopify'])
      const report=reconcileHq(invites,inputs.reverse(),at)
      evidenceEqual(report.blocked.length,0)
      evidenceEqual(report.preview.orders.length,1)
      const [row]=report.preview.orders
      evidenceEqual(canonicalDigest(report),manifest.report_digest)
      evidenceDeepEqual([row.hqOrder,row.partner,row.detail?.trial?.version,row.sourceUpdatedAt,row.totalTwd,report.preview.totalTwd],
        [bound.hq,bound.subject,saved.rule,numeric(saved.sourceUpdatedAt),saved.amount,saved.amount])
      const latest=inputs.reduce((a,b)=>a.evidence.sourceUpdatedAt!>b.evidence.sourceUpdatedAt!?a:b)
      evidenceOk(latest.evidence.basket.refunds)
      const refunds=Object.fromEntries(latest.evidence.basket.refunds.map(r=>[r.id,JSON.stringify([
        r.cents,r.parts.map(p=>JSON.stringify([p.lineId,p.cents])).sort(),
      ])]))
      evidenceDeepEqual(refunds,saved.refunds)
      for(const [id,value] of Object.entries(previousRefunds)) evidenceEqual(refunds[id],value)
      previousRefunds=refunds
      history.push({tenant,hqOrder:row.hqOrder,asOf:at,sourceUpdatedAt:numeric(saved.sourceUpdatedAt),rule:saved.rule,amount:saved.amount})
      if(at===asOf) selected=report
    }
    evidenceEqual(used.size,byProof.size)
    evidenceOk(selected)
    return {tenant,report:selected,history:history.filter(h=>h.asOf<=asOf)}
  })
}
