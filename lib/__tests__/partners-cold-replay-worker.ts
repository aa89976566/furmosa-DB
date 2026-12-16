// Fresh Node process: receives ONLY the isolated fixture directory, not the
// original events, signer, reports, amount or expected results. No fixtures imported.
import assert from 'node:assert/strict'
import { realpath, readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { PGlite } from '@electric-sql/pglite'
import { canonicalDigest, readColdSnapshot } from './partners-cold-replay.ts'
import { startSyntheticStaffPreview } from '../partners/staff-preview-http.ts'
import { startSyntheticMemberEarningsPreview } from '../partners/member-earnings-preview.ts'

async function run() {
  assert.equal(process.argv.length,3)
  const dir=await realpath(process.argv[2])
  assert.ok(dirname(dir)===await realpath(tmpdir()) && basename(dir).startsWith('partners-synthetic-'))
  const db=new PGlite(dir)
  try {
    assert.deepEqual((await db.query('select id from sandbox_guard')).rows,[{id:'partners-synthetic-1'}])
    const tenants=(await db.query<{tenant:string}>('select distinct tenant from attribution')).rows
    assert.equal(tenants.length,1)
    const [{tenant}]=tenants
    const subjects=(await db.query<{subject:string}>(`select distinct subject from attribution join invite using (tenant,code) where tenant=$1`,[tenant])).rows
    assert.equal(subjects.length,1)
    const [{subject}]=subjects
    const others=(await db.query<{subject:string}>(`select subject from invite where tenant=$1 and subject<>$2 order by subject limit 1`,[tenant,subject])).rows
    assert.equal(others.length,1)
    const stages=(await db.query<{as_of:string}>('select distinct as_of::text from estimate where tenant=$1 order by as_of',[tenant])).rows.map(r=>Number(r.as_of)).sort((a,b)=>a-b)
    assert.ok(stages.length>0 && stages.every(x=>Number.isSafeInteger(x)&&x>=0))
    let now=stages[0]
    const expiresAt=stages.at(-1)!+1
    const evidenceDigests:string[]=[]
    const load=async (authorizedTenant:string)=>{
      assert.equal(authorizedTenant,tenant)
      const snapshot=await readColdSnapshot(db,tenant,now)
      evidenceDigests.push(canonicalDigest(snapshot.report))
      return snapshot
    }
    const staff=await startSyntheticStaffPreview({tenant,now:()=>now,load,
      template:await readFile('docs/partners/FURMOSA-Reconciliation.html','utf8'),
      grants:[{tenant,subject:'staff-demo',scope:'partners:staff-preview',expiresAt}]})
    try {
      const member=await startSyntheticMemberEarningsPreview({tenant,now:()=>now,load,
        template:await readFile('docs/partners/FURMOSA-Earnings-ReadOnly.html','utf8'),
        grants:[subject,others[0].subject].map(subject=>({tenant,subject,scope:'partners:read-own',expiresAt}))})
      try {
        const request=async (url:string,authorization:string)=>{
          const response=await fetch(url,{headers:{Authorization:authorization}})
          assert.equal(response.headers.get('cache-control'),'no-store')
          const body=await response.text()
          assert.doesNotMatch(body,/buyer-private|sig=|DEMO26|PARTNER1|member-\d+|external-1|synthetic-extra|batch-/)
          if(response.status!==200) assert.doesNotMatch(body,/NT\$|id="amount"|data-twd=/)
          return {status:response.status,body,diagnostic:response.headers.get('x-partners-preview-diagnostic')}
        }
        const results=[]
        for(const at of stages) {
          now=at
          evidenceDigests.length=0
          const hq=await request(staff.url,staff.credentials[0])
          const own=await request(member.url,member.credentials[0])
          const other=await request(member.url,member.credentials[1])
          if(hq.status===503) assert.equal(hq.body,'測試對帳證據不一致，已暫緩顯示（STAFF_EVIDENCE_INCONSISTENT）')
          for(const result of [own,other]) if(result.status===503)
            assert.equal(result.body,'測試收益暫時無法讀取')
          results.push({at,statuses:[hq.status,own.status,other.status],
            diagnostics:[hq.diagnostic,own.diagnostic,other.diagnostic],
            hq: hq.body.match(/data-state="([^"]+)" data-reason="([^"]+)"(?: data-twd="(\d+)")?>/)?.slice(1).map(x=>x??null)??null,
            own:own.body.match(/<span id="amount">(\d+)<\/span>/)?.[1]??null,
            heading:own.body.match(/<h2 id="heading">([^<]+)<\/h2>/)?.[1]??null,
            other:other.body.match(/<span id="amount">(\d+)<\/span>/)?.[1]??null,
            history: hq.body.includes('NT$28')&&/NT\$26（差額 [−-]2）/.test(hq.body),
            digests:evidenceDigests.slice()})
        }
        console.log(JSON.stringify({pid:process.pid,results}))
      } finally {await member.close()}
    } finally {await staff.close()}
  } finally {await db.close()}
}
run().catch(()=>{console.error('Cold synthetic replay failed');process.exitCode=1})
