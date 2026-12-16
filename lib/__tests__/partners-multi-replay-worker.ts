// Test-only mixed-order cold read. No original fixture, signer, or expected
// result is imported; this worker receives only one isolated directory.
import assert from 'node:assert/strict'
import { realpath, readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { PGlite } from '@electric-sql/pglite'
import { canonicalDigest, engineDigest } from './partners-cold-replay.ts'
import { reconcileHq, type HqInput } from '../partners/hq.ts'
import type { Invite } from '../partners/referral.ts'
import { StaffEvidenceInconsistent } from '../partners/staff-reconciliation.ts'
import { startSyntheticStaffPreview } from '../partners/staff-preview-http.ts'
import { startSyntheticMemberEarningsPreview } from '../partners/member-earnings-preview.ts'

type StoredInput = Omit<HqInput,'order'> & { order: Omit<HqInput['order'],'orderedAt'> & {orderedAt:string} }
type Proof = { seq:number; body:StoredInput; digest:string }
type Manifest = { tenant:string; as_of:string; invites:Invite[]; roster:string[];
  proof_keys:string[]; engine:string; result:string }

function evidence(value:unknown): asserts value {
  if (!value) throw new StaffEvidenceInconsistent()
}

async function loadBatch(db:PGlite, tenant:string, asOf:number) {
  return db.transaction(async tx=>{
    await tx.exec('set transaction isolation level repeatable read read only')
    const guard=(await tx.query('select id from sandbox_guard')).rows
    evidence(JSON.stringify(guard)===JSON.stringify([{id:'partners-synthetic-multi-1'}]))
    const manifests=(await tx.query<Manifest>('select tenant,as_of::text,invites,roster,proof_keys,engine,result from batch')).rows
    evidence(manifests.length===1)
    const [m]=manifests
    evidence(m.tenant===tenant && m.as_of===String(asOf) && m.engine===engineDigest())
    const rows=(await tx.query<Proof>('select seq,body,digest from proof order by seq desc')).rows
    evidence(rows.length>0 && rows.every(r=>canonicalDigest(r.body)===r.digest))
    const keys=rows.map(r=>JSON.stringify([r.seq,r.digest])).sort()
    evidence(JSON.stringify(keys)===JSON.stringify(m.proof_keys))
    const inputs=rows.map(({body})=>{
      const orderedAt=new Date(body.order.orderedAt)
      evidence(Number.isFinite(orderedAt.getTime()) && orderedAt.toISOString()===body.order.orderedAt)
      evidence(body.order.deletedAt===null)
      return {...body,order:{...body.order,orderedAt}}
    })
    evidence(JSON.stringify([...new Set(inputs.map(r=>r.order.id))].sort())===JSON.stringify(m.roster))
    const report=reconcileHq(m.invites,inputs,asOf)
    evidence(canonicalDigest(report)===m.result)
    return {tenant,report,history:[]}
  })
}

async function run(){
  assert.equal(process.argv.length,3)
  const dir=await realpath(process.argv[2])
  assert.ok(dirname(dir)===await realpath(tmpdir()) && basename(dir).startsWith('partners-synthetic-multi-'))
  const db=new PGlite(dir)
  try {
    assert.deepEqual((await db.query('select id from sandbox_guard')).rows,[{id:'partners-synthetic-multi-1'}])
    const rows=(await db.query<{tenant:string;as_of:string;invites:Invite[]}>('select tenant,as_of::text,invites from batch')).rows
    assert.equal(rows.length,1)
    const [{tenant,as_of,invites}]=rows, now=Number(as_of)
    assert.ok(Number.isSafeInteger(now)&&now>=0&&invites.length===4)
    const subjects=invites.map(i=>i.member)
    assert.equal(new Set(subjects).size,4)
    const digests:string[]=[]
    const load=async (t:string)=>{
      assert.equal(t,tenant)
      const snapshot=await loadBatch(db,t,now)
      digests.push(canonicalDigest(snapshot.report))
      return snapshot
    }
    const staff=await startSyntheticStaffPreview({tenant,now:()=>now,load,
      template:await readFile('docs/partners/FURMOSA-Reconciliation.html','utf8'),
      grants:[{tenant,subject:'staff-demo',scope:'partners:staff-preview',expiresAt:now+1}]})
    try {
      const member=await startSyntheticMemberEarningsPreview({tenant,now:()=>now,load,
        template:await readFile('docs/partners/FURMOSA-Earnings-ReadOnly.html','utf8'),
        grants:subjects.map(subject=>({tenant,subject,scope:'partners:read-own',expiresAt:now+1}))})
      try {
        async function request(url:string,authorization:string){
          const response=await fetch(url,{headers:{Authorization:authorization}})
          assert.equal(response.headers.get('cache-control'),'no-store')
          const body=await response.text()
          assert.doesNotMatch(body,/synthetic-buyer-|FUR00[1-4]|member-[A-D]|external-multi-|sig=/)
          if(response.status!==200)assert.doesNotMatch(body,/NT\$|id="amount"|data-twd=/)
          return {status:response.status,body,diagnostic:response.headers.get('x-partners-preview-diagnostic')}
        }
        const hq=await request(staff.url,staff.credentials[0])
        const results=await Promise.all(member.credentials.map(credential=>request(member.url,credential)))
        for(const row of results)assert.doesNotMatch(row.body,/HOLD_|multi-(normal|conflict|receipt)|STAFF_/)
        console.log(JSON.stringify({pid:process.pid,hq,results,digests}))
      }finally{await member.close()}
    }finally{await staff.close()}
  }finally{await db.close()}
}
run().catch(()=>{console.error('Mixed synthetic replay failed');process.exitCode=1})
