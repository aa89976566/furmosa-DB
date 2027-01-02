import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { createRequire } from 'node:module'
import { canonicalDigest, engineDigest } from './partners-cold-replay.ts'
import { reconcileHq } from '../partners/hq.ts'
import { cutoff, sample } from './hq-fixture.ts'

const sandbox=`
 create table sandbox_guard(id text primary key check(id='partners-synthetic-multi-1'));
 insert into sandbox_guard values ('partners-synthetic-multi-1');
 create table proof(seq integer primary key, body jsonb not null, digest text not null);
 create table batch(tenant text primary key, as_of bigint not null, invites jsonb not null,
   roster jsonb not null, proof_keys jsonb not null, engine text not null, result text not null);
 create function deny_edit() returns trigger language plpgsql as $$
   begin raise exception 'immutable synthetic batch'; end $$;
 create trigger locked before update or delete or truncate on proof for each statement execute function deny_edit();
 create trigger locked before update or delete or truncate on batch for each statement execute function deny_edit();
`
type Reply={status:number;body:string;diagnostic:string|null}
type Run={pid:number;hq:Reply;results:Reply[];digests:string[]}
const worker=fileURLToPath(new URL('./partners-multi-replay-worker.ts',import.meta.url))
async function cold(path:string):Promise<Run>{
  const {stdout}=await promisify(execFile)(process.execPath,['--experimental-strip-types',worker,path],{
    env:{NODE_ENV:'test',TZ:process.env.TZ??'Asia/Taipei'},timeout:60000,maxBuffer:2**20,
  })
  const run=JSON.parse(stdout) as Run
  assert.notEqual(run.pid,process.pid)
  return run
}

test('complete persisted mixed-order batch isolates a local conflict from unrelated earnings; missing proof refuses the batch',async()=>{
  // Separate synthetic boundary fixture; the original single copied-link
  // journey stays unchanged. Inputs here are already normalized/preverified,
  // not a claim that raw platform signatures were independently rechecked.
  const invites=['A','B','C','D'].map((id,i)=>({member:'member-'+id,code:'FUR00'+(i+1),from:0,until:null}))
  function order(id:string,index:number){
    const row=sample('multi-'+id)
    row.order.externalOrderId='external-multi-'+id
    row.evidence.buyer='synthetic-buyer-'+id
    row.evidence.clicks=[{...row.evidence.clicks![0],id:'click-'+id,buyer:row.evidence.buyer,code:invites[index].code}]
    return row
  }
  const normal=order('normal',0), normalLine=structuredClone(normal)
  normalLine.evidence.source='line'
  const conflict=order('conflict',1), conflictLine=structuredClone(conflict)
  conflictLine.evidence.source='line'
  conflictLine.evidence.basket.lines=conflictLine.evidence.basket.lines.map((l,i)=>i?l:{...l,cost:l.cost!+1})
  const receipt=order('receipt',2)
  receipt.evidence.parcels=receipt.evidence.parcels!.map(p=>({...p,customerReceivedAt:null}))
  const inputs=[normal,normalLine,normal,conflict,conflictLine,receipt]
  const report=reconcileHq(invites,inputs,cutoff)
  assert.deepEqual(report.blocked,[])
  assert.deepEqual(report.preview.orders.map(o=>[o.hqOrder,o.attribution,o.reason,o.totalTwd]),[
    ['multi-conflict','MATCH','HOLD_SOURCE_CONFLICT',0],
    ['multi-normal','MATCH','TRIAL',28],
    ['multi-receipt','MATCH','HOLD_RECEIPT',0],
  ])
  assert.equal(report.preview.totalTwd,28)
  assert.deepEqual(report,reconcileHq(invites,[...inputs].reverse(),cutoff))
  const path=await mkdtemp(tmpdir()+'/partners-synthetic-multi-')
  const damaged=await mkdtemp(tmpdir()+'/partners-synthetic-multi-')
  try {
    const db=new PGlite(path)
    try{
      await db.exec(sandbox)
      await db.transaction(async tx=>{
        const keys:string[]=[]
        for(const [seq,body] of inputs.entries()){
          const digest=canonicalDigest(body)
          await tx.query('insert into proof values ($1,$2::jsonb,$3)',[seq,JSON.stringify(body),digest])
          keys.push(JSON.stringify([seq,digest]))
        }
        await tx.query('insert into batch values ($1,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6,$7)',[
          'synthetic-multi',cutoff,JSON.stringify(invites),JSON.stringify([...new Set(inputs.map(r=>r.order.id))].sort()),
          JSON.stringify(keys.sort()),engineDigest(),canonicalDigest(report),
        ])
      })
      for(const sql of ['delete from proof where seq=4','update batch set result=engine','truncate proof'])
        await assert.rejects(db.exec(sql),/immutable synthetic batch/)
    }finally{await db.close()}
    const run=await cold(path)
    assert.equal(run.hq.status,200)
    assert.equal(run.hq.diagnostic,null)
    assert.equal(run.digests.length,5)
    assert.ok(run.digests.every(d=>d===canonicalDigest(report)))
    assert.match(run.hq.body,/data-state="hold" data-reason="HOLD_SOURCE_CONFLICT"/)
    assert.match(run.hq.body,/data-state="hold" data-reason="HOLD_RECEIPT"/)
    assert.match(run.hq.body,/data-state="ok" data-reason="TRIAL" data-twd="28"/)
    const {JSDOM}=createRequire(import.meta.url)('jsdom')
    const dom=new JSDOM(run.hq.body,{runScripts:'outside-only'})
    try{
      const doc:Document=dom.window.document
      dom.window.eval(doc.querySelector('script')!.textContent!)
      assert.equal(doc.querySelector('#stats')!.textContent,'待查核 2 筆　已試算 1 筆　略過 0 筆')
      assert.equal(doc.querySelector('#total')!.textContent,'NT$28')
      doc.querySelector<HTMLButtonElement>('[data-filter=hold]')!.click()
      assert.equal([...doc.querySelectorAll('details')].filter(c=>!c.hidden).length,2)
      assert.equal(doc.querySelector('#total')!.textContent,'NT$28')
    }finally{dom.window.close()}
    const [normalMember,conflictMember,receiptMember,other]=run.results
    assert.equal(normalMember.status,200)
    assert.match(normalMember.body,/<span id="amount">28<\/span>/)
    assert.equal(receiptMember.status,409)
    assert.equal(receiptMember.body,'收益證據不一致，已暫緩顯示')
    assert.equal(other.status,200)
    assert.match(other.body,/<span id="amount">0<\/span>/)
    assert.match(other.body,/目前沒有可計試算/)
    // Known limitation: replay currently drops the partner on source
    // conflict even when attribution was MATCH. Characterize it, without
    // freezing this behavior as the desired member acceptance contract.
    if(conflictMember.status===409)assert.equal(conflictMember.body,receiptMember.body)
    else {
      assert.equal(conflictMember.status,200)
      assert.equal(conflictMember.body,other.body)
      console.log('OPEN_MEMBER_GAP: matched source conflict still indistinguishable from unrelated zero; pending policy review')
    }
    // The existing browser job invokes partners-store.test.ts; render
    // the exact HTML read from the cold HTTP service, never a demo snapshot.
    if(process.env.PARTNERS_BROWSER_ACCEPTANCE==='1'){
      const {chromium}=await import('playwright-core')
      const browser=await chromium.launch({headless:true})
      try{
        for(const width of [1440,390,320]){
          const page=await browser.newPage({viewport:{width,height:900},timezoneId:'Europe/Lisbon',
            offline:true,isMobile:width<540,hasTouch:width<540,serviceWorkers:'block'})
          try{
            await page.setContent(run.hq.body)
            assert.equal(await page.locator('#stats').innerText(),'待查核 2 筆　已試算 1 筆　略過 0 筆')
            assert.equal(await page.locator('#total').innerText(),'NT$28')
            await page.locator('[data-filter=hold]').click()
            assert.equal(await page.locator('details:visible').count(),2)
            assert.equal(await page.locator('#total').innerText(),'NT$28')
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
            await page.setContent(normalMember.body)
            assert.equal(await page.locator('#amount').innerText(),'28')
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth))
            await page.setContent(other.body)
            assert.equal(await page.locator('#amount').innerText(),'0')
            await page.setContent(receiptMember.body)
            assert.equal(await page.locator('#amount').count(),0)
          }finally{await page.close()}
        }
      }finally{await browser.close()}
    }
    // A missing conflicting row is different from a valid complete batch
    // with an actual conflict. Only a disposable clone is deliberately damaged.
    await cp(path,damaged,{recursive:true})
    const clone=new PGlite(damaged)
    try{
      await clone.exec('alter table proof disable trigger locked; delete from proof where seq=4')
    }finally{await clone.close()}
    const rejected=await cold(damaged)
    assert.equal(rejected.hq.status,503)
    assert.equal(rejected.hq.diagnostic,'STAFF_EVIDENCE_INCONSISTENT')
    assert.deepEqual(rejected.digests,[])
    for(const row of rejected.results){
      assert.equal(row.status,503)
      assert.equal(row.diagnostic,null)
      assert.equal(row.body,'測試收益暫時無法讀取')
    }
  }finally{
    await rm(path,{force:true,recursive:true})
    await rm(damaged,{force:true,recursive:true})
  }
})
