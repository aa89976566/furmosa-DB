import './partners-multi-replay-case.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { request as httpRequest } from 'node:http'
import { type StaffEstimateHistory } from '../partners/staff-reconciliation.ts'
import { startSyntheticStaffPreview } from '../partners/staff-preview-http.ts'
import { startSyntheticMemberEarningsPreview } from '../partners/member-earnings-preview.ts'
import { startSyntheticMemberSharePreview } from '../partners/member-share-preview.ts'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { acceptedBody, canonicalDigest, directoryDigest, engineDigest, readColdSnapshot } from './partners-cold-replay.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { createHash, randomBytes } from 'node:crypto'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { currentShareMatches, reviewDigest } from '../partners/catalog.ts'
import { memberEarnings } from '../partners/earnings.ts'
import { rehearseCheckout, type PreviewCheckout } from '../partners/shop-preview.ts'
import { reconcileHq } from '../partners/hq.ts'
import { catalog, article, member } from './share-fixture.ts'
import { sample, cutoff, day, lateRefund } from './hq-fixture.ts'

// Deliberately test-only. No connection string, external API or production migration.
const schema = `
  create table sandbox_guard (id text primary key check (id='partners-synthetic-1'));
  insert into sandbox_guard values ('partners-synthetic-1');
  create table invite (
    tenant text not null, subject text not null, code text primary key check (code ~ '^[A-Z0-9]{6,24}$'),
    from_at bigint not null check (from_at>=0), until_at bigint check (until_at>from_at),
    unique (tenant, subject), unique (tenant, code)
  );
  create table registration (
    tenant text not null, code text not null, target text not null,
    revision text not null check (revision ~ '^[a-f0-9]{64}$'),
    primary key (tenant, code, target, revision),
    foreign key (tenant, code) references invite (tenant, code)
  );
  create table attribution (
    tenant text not null, hq text not null, shop text not null, external_id text not null,
    code text not null, target text not null, revision text not null,
    primary key (tenant, hq), unique (shop, external_id),
    foreign key (tenant, code, target, revision) references registration
  );
  create table estimate (
    tenant text not null, hq text not null, as_of bigint not null, rule text not null,
    amount integer not null check (amount >= 0),
    source_at bigint not null check (source_at >= 0 and source_at <= as_of),
    refunds jsonb not null check (jsonb_typeof(refunds) = 'object'),
    primary key (tenant, hq, as_of, rule),
    foreign key (tenant, hq) references attribution
  );
  create table checkout_proof (
    tenant text not null, source text not null, shop text not null, event_id text not null,
    hq text not null, source_at bigint not null, digest text not null check (digest ~ '^[a-f0-9]{64}$'),
    body_digest text not null check (body_digest ~ '^[a-f0-9]{64}$'),
    body jsonb not null check (jsonb_typeof(body)='object'),
    primary key (tenant,source,shop,event_id),
    foreign key (tenant,hq) references attribution
  );
  create table estimate_batch (
    tenant text not null, batch_id text not null, hq text not null, as_of bigint not null, rule text not null,
    proofs jsonb not null check (jsonb_typeof(proofs) = 'array'),
    primary key (tenant,batch_id),
    -- The same trial version has exactly one accepted evidence batch.
    constraint estimate_batch_version_key unique (tenant,hq,as_of,rule),
    foreign key (tenant,hq,as_of,rule) references estimate
  );
  create table replay_manifest (
    tenant text not null, batch_id text not null, directory_digest text not null check (directory_digest ~ '^[a-f0-9]{64}$'),
    engine_digest text not null check (engine_digest ~ '^[a-f0-9]{64}$'),
    report_digest text not null check (report_digest ~ '^[a-f0-9]{64}$'),
    body_proofs jsonb not null check (jsonb_typeof(body_proofs)='array'),
    primary key (tenant,batch_id), foreign key (tenant,batch_id) references estimate_batch
  );
  create function deny_edit() returns trigger language plpgsql as $$
    begin raise exception 'immutable preview'; end $$;
  ${['invite','registration','attribution','estimate','checkout_proof','estimate_batch','replay_manifest'].map(table =>
    'create trigger locked before update or delete or truncate on ' + table +
    ' for each statement execute function deny_edit();').join('\n')}
`

// Exact synthetic event content only. Object field order and delivery order
// are immaterial; array order inside a delivery remains part of the proof.
const eventDigest = canonicalDigest

// The checkout gets exactly what this member copies from the HTTP share page.
// Local Node tests exercise the real page script with a DOM clipboard double;
// the existing explicit CI mode instead requires the actual Chromium clipboard.
async function copyArticleLink(signer: ReturnType<typeof createPreviewSigner>, at: number) {
  const tenant = article.tenant
  const share = await startSyntheticMemberSharePreview({tenant, signer,
    now: () => at - 1, expires: () => at + 1,
    grants: [{tenant, subject: member, scope: 'partners:share-own', expiresAt: at}],
    template: readFileSync('docs/partners/FURMOSA-Share.html','utf8'),
    load: async requested => { assert.equal(requested,tenant); return {tenant,catalog} },
  })
  try {
    const [credential] = share.credentials
    if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
      const {chromium} = await import('playwright-core')
      const browser = await chromium.launch({headless:true})
      try {
        const context = await browser.newContext({viewport:{width:375,height:900},
          isMobile:true,hasTouch:true,serviceWorkers:'block'})
        try {
          const unexpected: string[] = []
          await context.grantPermissions(['clipboard-read','clipboard-write'],{origin:new URL(share.url).origin})
          await context.route('**/*',async route => {
            const req = route.request()
            if (req.url()===share.url && req.method()==='GET' && req.resourceType()==='document')
              await route.continue({headers:{...req.headers(),authorization:credential}})
            else { unexpected.push(req.resourceType()); await route.abort() }
          })
          const page=await context.newPage()
          page.setDefaultTimeout(5000)
          assert.equal((await page.goto(share.url))?.status(),200)
          await page.locator('#story').tap()
          await page.locator('#open').tap()
          await page.locator('#copy').tap()
          await page.getByText('已複製推薦連結。',{exact:true}).waitFor()
          const raw=await page.evaluate(()=>navigator.clipboard.readText())
          assert.ok(raw && raw===await page.locator('#link').inputValue())
          assert.deepEqual(unexpected,[])
          console.info('Partners integrated journey: Chromium copied one signed article link')
          return raw
        } finally { await context.close() }
      } finally { await browser.close() }
    }
    const response=await fetch(share.url,{headers:{Authorization:credential}})
    assert.equal(response.status,200)
    const {JSDOM}=createRequire(import.meta.url)('jsdom')
    const dom=new JSDOM(await response.text(),{runScripts:'outside-only'})
    try {
      const doc:Document=dom.window.document
      const panel=doc.querySelector('dialog')!
      panel.showModal=()=>{panel.open=true}
      panel.close=()=>{panel.open=false}
      let copied=''
      Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async (raw:string)=>{copied=raw}}})
      dom.window.eval(doc.querySelector('script')!.textContent!)
      doc.getElementById('story')!.click()
      doc.getElementById('open')!.click()
      await doc.getElementById('copy')!.onclick!(new dom.window.MouseEvent('click'))
      assert.match(doc.getElementById('status')!.textContent!,/已複製/)
      assert.ok(copied && copied===(doc.getElementById('link') as HTMLInputElement).value)
      return copied
    } finally { dom.window.close() }
  } finally { await share.close() }
}

// Read from the same post-restart HTTP endpoint, not the standalone member
// earnings fixture. Different contexts ensure no cross-member credentials.
async function checkPersistedMemberBrowser(url:string, credentials:readonly string[], select:(at:number)=>void) {
  const {chromium}=await import('playwright-core')
  const browser=await chromium.launch({headless:true})
  try {
    for (const width of [1280,375,320]) {
      for (const [index,credential] of credentials.entries()) {
        const context=await browser.newContext({viewport:{width,height:900},
          isMobile:width<540,hasTouch:width<540,serviceWorkers:'block'})
        try {
          const unexpected:string[]=[]
          await context.route('**/*',async route=>{
            const req=route.request()
            if(req.url()===url && req.method()==='GET' && req.resourceType()==='document')
              await route.continue({headers:{...req.headers(),authorization:credential}})
            else {unexpected.push(req.resourceType()); await route.abort()}
          })
          const page=await context.newPage()
          page.setDefaultTimeout(5000)
          for (const [stage,asOf] of [cutoff-1,cutoff,cutoff+day].entries()) {
            select(asOf)
            const response=stage===0?await page.goto(url):await page.reload()
            assert.equal(response?.status(),200)
            assert.equal(response?.headers()['cache-control'],'no-store')
            assert.equal(await page.locator('#amount').innerText(),String(index===0?[0,28,26][stage]:0))
            assert.equal(await page.locator('#day').innerText(),stage===2?'2026-12-25':'2026-12-24')
            assert.equal(await page.locator('#heading').innerText(),index===0?(stage===0?'有推薦訂單尚待滿期':'目前試算結果'):'目前沒有可計試算')
            assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true)
            assert.doesNotMatch(await page.content(),/buyer-private|external-1|sig=|batch-|DEMO26|PARTNER1/)
          }
          assert.deepEqual(unexpected,[])
        } finally {await context.close()}
      }
      console.info('Partners integrated journey: persisted member views '+width+'px PASS')
    }
  } finally {await browser.close()}
}

type ColdStage = {at:number;statuses:number[];diagnostics:(string|null)[];hq:(string|null)[]|null;own:string|null;heading:string|null;
  other:string|null;history:boolean;digests:string[]}
async function checkColdRestart(dir:string, expected:Map<number,string>, code:string) {
  const worker=fileURLToPath(new URL('./partners-cold-replay-worker.ts',import.meta.url))
  const cold=async (path:string)=>{
    const {stdout}=await promisify(execFile)(process.execPath,['--experimental-strip-types',worker,path],{
      env:{TZ:process.env.TZ??'UTC',NODE_ENV:'test'},timeout:30000,maxBuffer:1024*1024,
    })
    const result=JSON.parse(stdout) as {pid:number;results:ColdStage[]}
    assert.notEqual(result.pid,process.pid)
    assert.equal(result.results.length,3)
    return result.results
  }
  const normal=await cold(dir)
  for(const [i,row] of normal.entries()) {
    assert.equal(row.at,[cutoff-1,cutoff,cutoff+day][i])
    assert.deepEqual(row.statuses,[200,200,200])
    assert.deepEqual(row.diagnostics,[null,null,null])
    assert.deepEqual(row.hq,[i===0?'hold':'ok',i===0?'WAIT':'TRIAL',[null,'28','26'][i]])
    assert.equal(row.own,['0','28','26'][i])
    assert.equal(row.heading,i===0?'有推薦訂單尚待滿期':'目前試算結果')
    assert.equal(row.other,'0')
    assert.deepEqual(row.digests,Array(3).fill(expected.get(row.at)))
  }
  assert.equal(normal[2].history,true)
  // Attack the copies only; disable fixture triggers deliberately to model
  // storage corruption, not an available application write operation.
  for(const kind of ['missing','one-byte','body-and-hash','same-total-line','rule-engine'] as const) {
    const damaged=await mkdtemp(join(tmpdir(),'partners-synthetic-damage-'))
    try {
      await cp(dir,damaged,{recursive:true})
      const copy=new PGlite(damaged)
      try {
        if(kind==='rule-engine') {
          await copy.exec('alter table replay_manifest disable trigger locked')
          await copy.query('update replay_manifest set engine_digest=$1',['0'.repeat(64)])
        } else if(kind==='same-total-line') {
          await copy.exec('alter table replay_manifest disable trigger locked')
          // A different detail with the same total is not an accepted version.
          const input=lateRefund()
          input.evidence.clicks=input.evidence.clicks!.map(c=>({...c,code}))
          const report=reconcileHq(catalog.invites,[input],cutoff+day)
          assert.equal(canonicalDigest(report),expected.get(cutoff+day))
          const lines=report.preview.orders[0].detail!.trial!.rows
          lines[0].twd++;lines[1].twd--
          assert.equal(lines.reduce((sum,l)=>sum+l.twd,0),26)
          await copy.query('update replay_manifest set report_digest=$1 where batch_id=$2',
            [canonicalDigest(report),'batch-'+(cutoff+day)])
        } else {
          await copy.exec('alter table checkout_proof disable trigger locked')
          if(kind==='missing') await copy.exec("delete from checkout_proof where source='line'")
          else {
            // Exactly one ASCII digit in accepted normalized cost changes.
            const before=(await copy.query<{body:unknown;body_digest:string}>(`select body,body_digest from checkout_proof where source='line'`)).rows[0]
            await copy.exec(`update checkout_proof set body=jsonb_set(body,'{input,evidence,basket,lines,0,cost}','6501') where source='line'`)
            const after=(await copy.query<{body:unknown;body_digest:string}>(`select body,body_digest from checkout_proof where source='line'`)).rows[0]
            assert.equal(JSON.stringify(before.body).replace('6500','6501'),JSON.stringify(after.body))
            assert.equal(before.body_digest,after.body_digest)
            assert.notEqual(canonicalDigest(after.body),after.body_digest)
            if(kind==='body-and-hash') await copy.query("update checkout_proof set body_digest=$1 where source='line'",[canonicalDigest(after.body)])
          }
        }
        assert.deepEqual((await copy.query('select amount from estimate order by as_of')).rows,[{amount:0},{amount:28},{amount:26}])
      } finally {await copy.close()}
      for(const row of await cold(damaged)) {
        assert.deepEqual(row.statuses,[503,503,503],kind)
        assert.deepEqual(row.diagnostics,['STAFF_EVIDENCE_INCONSISTENT',null,null],kind)
        assert.deepEqual([row.hq,row.own,row.other,row.heading],[null,null,null,null],kind)
        assert.deepEqual(row.digests,[],kind)
      }
    } finally {await rm(damaged,{recursive:true,force:true})}
  }
  console.info('Partners cold replay: fresh process reconstructed three versions; five damaged-copy cases refused on HQ and both member views')
}

test('isolated store binds copied signed link to one HQ order and retains refund history across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'partners-synthetic-'))
  let db = new PGlite(dir)
  try {
    await db.exec(schema)
    const { tenant, id } = article

    const digest = reviewDigest(article)
    const web = sample()
    const at = web.evidence.clicks![0].at
    const signer = createPreviewSigner(randomBytes(32))
    const link = await copyArticleLink(signer,at)
    // Never call issue again or reconstruct the clipboard text.
    const linkDigest = createHash('sha256').update(link).digest('hex')
    const verified = signer.verify({ tenant, catalog }, article, link, at)
    assert.ok(verified && verified.member === member)
    const { code, url } = verified
    const click = { ...web.evidence.clicks![0], code }
    web.evidence.clicks = [click]
    assert.ok(currentShareMatches(catalog, article, member, click.at, url))
    assert.equal(currentShareMatches(catalog, article, member, click.at, url.replace(code,'PARTNER1')), false)
    const insert = 'insert into invite values ($1,$2,upper(trim($3)),$4,$5)'
    for (const i of catalog.invites) await db.query(insert, [tenant,i.member,i.code,i.from,i.until])
    for (const shop of [tenant,'other'])
      await assert.rejects(db.query(insert,[shop,'replacement',' demo26 ',0,null]), /unique constraint/)
    await db.query('insert into registration values ($1,$2,$3,$4)',[tenant,code,id,digest])
    const sql = 'insert into attribution values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning hq'
    const { externalStore, externalOrderId, id: hq } = web.order
    const values = [tenant,hq,externalStore,externalOrderId,code,id,digest]
    await assert.rejects(db.query(sql,[...values.slice(0,6),'0'.repeat(64)]), /foreign key/)
    const bind = async (args: typeof values) => {
      if ((await db.query(sql,args)).rows.length) return 'INSERTED'
      const same = await db.query(
        'select 1 from attribution where tenant=$1 and hq=$2 and shop=$3 and external_id=$4 and code=$5 and target=$6 and revision=$7', args)
      if (!same.rows.length) throw new Error('ATTRIBUTION_CONFLICT')
      return 'REPLAY'
    }
    assert.deepEqual((await Promise.all([bind(values),bind(values)])).sort(), ['INSERTED','REPLAY'])
    await db.query('insert into registration values ($1,$2,$3,$4)',[tenant,'PARTNER1',id,digest])
    await assert.rejects(bind([tenant,hq,externalStore,externalOrderId,'PARTNER1',id,digest]), /ATTRIBUTION_CONFLICT/)
    await assert.rejects(bind([tenant,'other-hq',externalStore,externalOrderId,code,id,digest]), /ATTRIBUTION_CONFLICT/)
    assert.equal(await bind(values), 'REPLAY')
    const chat = structuredClone(web)
    chat.evidence.source = 'line'
    const refund = lateRefund()
    refund.evidence.clicks = [click]
    const delivery = (row: typeof web): PreviewCheckout => {
      const { clicks: _clicks, ...evidence } = row.evidence
      return {
        eventId: 'synthetic-' + evidence.sourceUpdatedAt,
        input: { order: row.order, evidence },
        touch: { ...click, buyer: click.buyer!, target: article, url: link },
      }
    }
    const coldExpected = new Map<number,string>()
    const save = async (rows: typeof web[], asOf: number, batchId = 'batch-' + asOf,
      events = rows.map(delivery)) => {
      const report = rehearseCheckout({ tenant, catalog }, signer.verify, events, asOf)
      if (report.blocked.length)
        throw new Error(report.blocked.flatMap(row => row.reasons).join(','))
      assert.ok(events.every(e => e.input.order.id === hq &&
        e.input.order.externalStore === externalStore && e.input.order.externalOrderId === externalOrderId &&
        e.touch?.target.id === id && e.touch.target.tenant === tenant &&
        e.touch.target.kind === article.kind &&
        createHash('sha256').update(e.touch.url).digest('hex') === linkDigest &&
        signer.verify({ tenant, catalog }, article, e.touch.url, e.touch.at)?.code === code))
      const snapshots = events.map(e => e.input)
      const [order] = report.preview.orders
      assert.equal(order.reason, asOf === cutoff-1 ? 'WAIT' : 'TRIAL')
      assert.equal(order.partner, member)
      const view = memberEarnings({ scope: 'partners:read-own', subject: member, expiresAt: asOf + 1 },report,asOf)
      assert.ok(view && order.detail?.trial)
      assert.equal(report.preview.orders.length, 1)
      assert.equal(report.blocked.length, 0)
      // The replay engine validated the cumulative snapshots. Keep the latest
      // refund evidence. Separately keep only accepted synthetic replay inputs,
      // not the raw checkout URL or signing key.
      const latest = snapshots.reduce((a,b) =>
        a.evidence.sourceUpdatedAt! > b.evidence.sourceUpdatedAt! ? a : b)
      const refunds = latest.evidence.basket.refunds
      assert.ok(refunds)
      // Scalar signatures make JSONB containment exact per ID, even for splits.
      const evidence = Object.fromEntries(refunds.map(r => [r.id, JSON.stringify([
        r.cents, r.parts.map(p => JSON.stringify([p.lineId,p.cents])).sort(),
      ])]))
      assert.equal(order.sourceUpdatedAt, latest.evidence.sourceUpdatedAt)
      const args = [tenant,hq,asOf,order.detail.trial.version,view.estimateTwd,order.sourceUpdatedAt,JSON.stringify(evidence)]
      const bodies = new Map(events.map(e => [JSON.stringify([
        e.input.evidence.source, externalStore, e.eventId, e.input.evidence.sourceUpdatedAt, eventDigest(e),
      ]),acceptedBody(e,code,digest,linkDigest)]))
      const proofs=[...bodies.keys()].sort()
      const bodyProofs=proofs.map(proof=>JSON.stringify([proof,canonicalDigest(bodies.get(proof))])).sort()
      const reportDigest=canonicalDigest(report)
      const manifestArgs=[tenant,batchId,directoryDigest(catalog.invites),engineDigest(),reportDigest,JSON.stringify(bodyProofs)]
      const batchArgs = [tenant,batchId,hq,asOf,order.detail.trial.version,JSON.stringify(proofs)]
      return db.transaction(async tx => {
        const inserted = await tx.query(`
          insert into estimate values ($1,$2,$3,$4,$5,$6,$7::jsonb)
          on conflict do nothing returning hq`, args)
        // Check both neighbours (including late backfill) and exact retries.
        // Throwing also rolls back a newly inserted inconsistent snapshot.
        const conflicts = await tx.query(`
          select 1 from estimate where tenant=$1 and hq=$2 and rule=$4 and (
            (as_of = $3 and (amount <> $5 or source_at <> $6 or refunds <> $7::jsonb)) or
            (as_of < $3 and not (refunds <@ $7::jsonb)) or
            (as_of > $3 and not (refunds @> $7::jsonb))
          ) limit 1`, args)
        if (conflicts.rows.length) throw new Error('REFUND_HISTORY_CONFLICT')
        for (const proof of proofs) {
          const [source,shop,eventId,sourceAt,hash] = JSON.parse(proof)
          const body=bodies.get(proof)!
          const eventArgs = [tenant,source,shop,eventId,hq,sourceAt,hash,canonicalDigest(body),JSON.stringify(body)]
          await tx.query(`
            insert into checkout_proof values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
            on conflict do nothing`, eventArgs)
          const match = await tx.query(`
            select 1 from checkout_proof where tenant=$1 and source=$2 and shop=$3 and
              event_id=$4 and hq=$5 and source_at=$6 and digest=$7 and body_digest=$8 and body=$9::jsonb`, eventArgs)
          if (!match.rows.length) throw new Error('CHECKOUT_EVENT_CONFLICT')
        }
        await tx.query(`
          insert into estimate_batch values ($1,$2,$3,$4,$5,$6::jsonb)
          on conflict do nothing`, batchArgs)
        const match = await tx.query(`
          select 1 from estimate_batch where tenant=$1 and batch_id=$2 and hq=$3
            and as_of=$4 and rule=$5 and proofs=$6::jsonb`, batchArgs)
        // Either the batch ID or the immutable version key may conflict.
        // Match every field before accepting a retry; otherwise roll back
        // even newly inserted checkout proof rows. A new ID at the same
        // version is not a retry (reuse the original ID).
        if (!match.rows.length) throw new Error('BATCH_CONFLICT')
        await tx.query(`insert into replay_manifest values ($1,$2,$3,$4,$5,$6::jsonb) on conflict do nothing`,manifestArgs)
        const accepted=await tx.query(`select 1 from replay_manifest where tenant=$1 and batch_id=$2 and
          directory_digest=$3 and engine_digest=$4 and report_digest=$5 and body_proofs=$6::jsonb`,manifestArgs)
        if(!accepted.rows.length) throw new Error('REPLAY_MANIFEST_CONFLICT')
        return inserted.rows.length ? 'INSERTED' : 'REPLAY'
      }).then(result=>{coldExpected.set(asOf,reportDigest);return result})
    }
    const unsigned = delivery(web)
    unsigned.touch!.url = unsigned.touch!.url.split('&sig=')[0]
    await assert.rejects(save([web],cutoff,'unsigned',[unsigned]), /INVALID_SHARE_LINK/)
    const wrongBuyer = delivery(web)
    wrongBuyer.touch!.buyer = 'other-test-buyer'
    await assert.rejects(save([web],cutoff,'mismatch',[wrongBuyer]), /UNVERIFIED_BUYER/)
    const decorated = delivery(web)
    decorated.touch!.url += '&utm_source=synthetic'
    await assert.rejects(save([web],cutoff,'changed-clipboard',[decorated]), /INVALID_SHARE_LINK/)
    assert.deepEqual((await db.query('select amount from estimate')).rows, [])
    assert.deepEqual((await db.query('select batch_id from estimate_batch')).rows, [])
    assert.deepEqual((await db.query('select event_id from checkout_proof')).rows, [])
    // Persist the pre-maturity version before advancing the trusted clock.
    assert.equal(await save([web,chat,web],cutoff-1),'INSERTED')
    // Two first attempts at the same batch share one committed estimate.
    assert.deepEqual((await Promise.all([
      save([web,chat],cutoff),save([chat,web,web],cutoff),
    ])).sort(),['INSERTED','REPLAY'])
    await save([chat,refund,web,refund],cutoff + day)
    assert.equal(await save([web,refund,chat],cutoff + day), 'REPLAY')
    // Same result does not make a different batch or changed event equivalent.
    await assert.rejects(save([refund,web],cutoff + day), /BATCH_CONFLICT/)
    // A caller cannot escape same-version evidence comparison by choosing
    // a new batch ID. Even equal money and a completely valid checkout set
    // are not enough to replace the first accepted batch identity.
    assert.equal(rehearseCheckout({tenant,catalog},signer.verify,[refund,web].map(delivery),cutoff+day).preview.totalTwd,26)
    await assert.rejects(save([refund,web],cutoff+day,'alias-missing-line'), /BATCH_CONFLICT/)
    await assert.rejects(save([refund,web,chat],cutoff+day,'alias-identical'), /BATCH_CONFLICT/)
    const extra = {...delivery(web),eventId:'synthetic-extra'}
    const extraEvents = [web,chat,refund].map(delivery).concat(extra)
    assert.equal(rehearseCheckout({tenant,catalog},signer.verify,extraEvents,cutoff+day).preview.totalTwd,26)
    await assert.rejects(save([web,chat,refund],cutoff+day,'alias-extra',extraEvents), /BATCH_CONFLICT/)
    assert.equal((await db.query('select 1 from checkout_proof where event_id=$1',['synthetic-extra'])).rows.length,0)
    assert.equal((await db.query('select 1 from estimate_batch')).rows.length,3)
    const concurrent = await Promise.allSettled([
      save([chat,refund,web],cutoff+day),
      save([web,refund],cutoff+day,'alias-concurrent'),
    ])
    assert.deepEqual(concurrent[0],{status:'fulfilled',value:'REPLAY'})
    assert.equal(concurrent[1].status,'rejected')
    if (concurrent[1].status === 'rejected') assert.match(String(concurrent[1].reason),/BATCH_CONFLICT/)
    await assert.rejects(save([refund,web,chat],cutoff + 2 * day,'batch-' + (cutoff + day)), /BATCH_CONFLICT/)
    const changed = delivery(refund)
    changed.input = structuredClone(changed.input)
    changed.input.evidence.basket.lines = changed.input.evidence.basket.lines.map(l =>
      ({ ...l, fees: l.fees! + 1 }))
    assert.equal(rehearseCheckout({tenant,catalog},signer.verify,[changed],cutoff + 2 * day).preview.totalTwd,26)
    await assert.rejects(save([refund],cutoff + 2 * day,'changed',[changed]), /CHECKOUT_EVENT_CONFLICT/)
    const moved = structuredClone(refund)
    moved.evidence.basket.refunds = [{ id: 'r', cents: 2000, parts: [{ lineId: 'b', cents: 2000 }] }]
    assert.equal(reconcileHq(catalog.invites,[moved],cutoff + day).preview.totalTwd,26)
    await assert.rejects(save([moved],cutoff + day), /REFUND_HISTORY_CONFLICT/)
    await assert.rejects(save([moved],cutoff + 2 * day), /REFUND_HISTORY_CONFLICT/)
    await assert.rejects(save([web],cutoff + 2 * day), /REFUND_HISTORY_CONFLICT/)
    const backfill = structuredClone(moved)
    backfill.evidence.sourceUpdatedAt = cutoff + 1
    await assert.rejects(save([backfill],cutoff + 1), /REFUND_HISTORY_CONFLICT/)
    await assert.rejects(db.exec("update estimate set refunds='{}'"), /immutable preview/)
    await assert.rejects(db.exec('truncate estimate'), /foreign key constraint/)
    await assert.rejects(db.exec('truncate estimate, estimate_batch, replay_manifest'), /immutable preview/)
    await assert.rejects(db.exec('delete from checkout_proof'), /immutable preview/)
    await assert.rejects(db.exec('update estimate_batch set batch_id=batch_id'), /immutable preview/)
    await assert.rejects(db.exec('update invite set subject=subject'), /immutable preview/)
    await assert.rejects(db.exec('delete from estimate'), /immutable preview/)
    await assert.rejects(db.exec('update checkout_proof set body=body'), /immutable preview/)
    await assert.rejects(db.exec('delete from replay_manifest'), /immutable preview/)
    const rawBodies=await db.query('select body::text from checkout_proof')
    assert.doesNotMatch(JSON.stringify(rawBodies.rows),/sig=|https?:/)
    await db.close()
    // Cold restart: the child receives only a temporary data directory. No
    // original fixture, signing key, report or expected amount crosses IPC.
    try { await checkColdRestart(dir,coldExpected,code) } finally { db = new PGlite(dir) }
    assert.deepEqual((await db.query('select id from sandbox_guard')).rows,[{ id: 'partners-synthetic-1' }])
    assert.equal(await save([refund,web,chat,refund],cutoff + day), 'REPLAY')
    await assert.rejects(save([refund,web],cutoff+day,'alias-after-restart'), /BATCH_CONFLICT/)
    await assert.rejects(save([moved],cutoff + day), /REFUND_HISTORY_CONFLICT/)
    const history = await db.query('select refunds from estimate order by as_of')
    assert.deepEqual(history.rows, [
      { refunds: {} }, { refunds: {} }, { refunds: { r: JSON.stringify([2000,[JSON.stringify(['a',2000])]]) } },
    ])
    const batches = await db.query('select batch_id, proofs from estimate_batch order by as_of')
    const persisted = await db.query('select source, event_id, source_at::text, digest from checkout_proof order by source,source_at')
    const expectedProofs = (rows: typeof web[]) => [...new Set(rows.map(delivery).map(e =>
      JSON.stringify([e.input.evidence.source,externalStore,e.eventId,e.input.evidence.sourceUpdatedAt,eventDigest(e)])))].sort()
    assert.deepEqual(batches.rows, [
      { batch_id: 'batch-' + (cutoff-1), proofs: expectedProofs([web,chat]) },
      { batch_id: 'batch-' + cutoff, proofs: expectedProofs([web,chat]) },
      { batch_id: 'batch-' + (cutoff + day), proofs: expectedProofs([web,chat,refund]) },
    ])
    assert.equal(persisted.rows.length, 3)
    const audit = JSON.stringify([batches.rows,persisted.rows])
    assert.doesNotMatch(audit, /buyer-private|sig=|DEMO26|https?:/)
    assert.deepEqual((await db.query('select source_at::text from estimate order by as_of')).rows, [
      { source_at: String(web.evidence.sourceUpdatedAt) }, { source_at: String(web.evidence.sourceUpdatedAt) },
      { source_at: String(refund.evidence.sourceUpdatedAt) },
    ])
    const read = (subject: string) => db.query(`
      select amount, amount - lag(amount) over (partition by tenant,hq,rule order by as_of) as delta
      from estimate join attribution using (tenant,hq) join invite using (tenant,code)
      where tenant=$1 and subject=$2 order by as_of`,[tenant,subject])
    assert.deepEqual((await read(member)).rows,[{amount:0,delta:null},{amount:28,delta:28},{amount:26,delta:-2}])
    assert.deepEqual((await read('member-1')).rows,[])
    const reports = [
      rehearseCheckout({tenant,catalog},signer.verify,[web,chat].map(delivery),cutoff-1),
      rehearseCheckout({tenant,catalog},signer.verify,[web,chat].map(delivery),cutoff),
      rehearseCheckout({tenant,catalog},signer.verify,[web,refund,chat].map(delivery),cutoff + day),
    ]
    const report = reports[2]
    // Only the original trusted synthetic source events are retained in memory.
    // After database restart, derive the replay input from the read batch proofs,
    // not from a hard-coded stage or a pre-rendered report.
    const sourceEvents = new Map([web,chat,refund].map(delivery).map(event => [eventDigest(event),event]))
    const template = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
    const grant = { tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: cutoff + day + 1 }
    let reads = 0
    let now = cutoff + day
    const expectedBatch = expectedProofs([web,chat,refund])
    const loadSnapshot = async (authorizedTenant: string, asOf: number) => {
      assert.equal(authorizedTenant,tenant)
      // Read the complete synthetic evidence inside one snapshot. The
      // request cannot supply a batch ID, a tenant or an amount.
      return db.transaction(async tx => {
        await tx.exec("set transaction isolation level repeatable read read only")
        assert.deepEqual((await tx.query("select id from sandbox_guard")).rows,
          [{id:'partners-synthetic-1'}])
        const saved = await tx.query<{batch_id:string;as_of:string;rule:string;proofs:string[]}>(`select batch_id,as_of::text,rule,proofs
          from estimate_batch where tenant=$1 and hq=$2 order by as_of`,[authorizedTenant,hq])
        const rule = report.preview.orders[0].detail!.trial!.version
        assert.deepEqual(saved.rows,[
          {batch_id:'batch-'+(cutoff-1),as_of:String(cutoff-1),rule,proofs:expectedProofs([web,chat])},
          {batch_id:'batch-'+cutoff,as_of:String(cutoff),rule,proofs:expectedProofs([web,chat])},
          {batch_id:'batch-'+(cutoff+day),as_of:String(cutoff+day),rule,proofs:expectedBatch},
        ])
        const stored = await tx.query<{proof:string}>(`select jsonb_build_array(source,shop,event_id,
          source_at,digest)::text as proof from checkout_proof where tenant=$1 and hq=$2`,
          [authorizedTenant,hq])
        assert.deepEqual(stored.rows.map(r=> JSON.stringify(JSON.parse(r.proof))).sort(),
          expectedProofs([web,chat,refund]))
        const rows = await tx.query<Omit<StaffEstimateHistory,'asOf'|'sourceUpdatedAt'> & {
          asOf: string; sourceUpdatedAt: string
        }>(`select tenant,hq as "hqOrder",as_of::text as "asOf",
         source_at::text as "sourceUpdatedAt",rule,amount from estimate where tenant=$1 and hq=$2
         order by as_of`,[authorizedTenant,hq])
        const history = rows.rows.map(h => ({
          ...h, asOf: Number(h.asOf), sourceUpdatedAt: Number(h.sourceUpdatedAt),
        }))
        const currentReport = reports.find(candidate => candidate.preview.asOf === asOf)
        assert.ok(currentReport)
        // The proof list above pins the synthetic events. Independently
        // replay them in another order, including refund retries, so even
        // equal totals cannot conceal a changed line or shifted allocation.
        const storedBatch = saved.rows.find(b=>Number(b.as_of)===asOf)
        assert.ok(storedBatch)
        const inputs = storedBatch.proofs.map(proof=>{
          const [source,shop,eventId,sourceAt,hash]=JSON.parse(proof)
          const event=sourceEvents.get(hash)
          assert.ok(event && eventDigest(event)===hash)
          assert.deepEqual([event.input.evidence.source,event.input.order.externalStore,event.eventId,event.input.evidence.sourceUpdatedAt],
            [source,shop,eventId,sourceAt])
          assert.equal(createHash('sha256').update(event.touch!.url).digest('hex'),linkDigest)
          return event
        })
        const replayed = rehearseCheckout({tenant,catalog},signer.verify,inputs.reverse(),asOf)
        assert.deepEqual(currentReport,replayed)
        const binding = await tx.query(`select subject from attribution join invite using (tenant,code)
          where tenant=$1 and hq=$2`,[authorizedTenant,hq])
        assert.deepEqual(binding.rows,[{subject:member}])
        assert.deepEqual(history,reports.map(({preview}) => {
          const [order] = preview.orders
          assert.equal(order.partner,member)
          return {
            tenant: authorizedTenant, hqOrder: order.hqOrder, asOf: preview.asOf,
            sourceUpdatedAt: order.sourceUpdatedAt, rule: order.detail!.trial!.version, amount: order.totalTwd,
          }
        }))
        assert.equal(replayed.preview.orders.length,1)
        assert.equal(replayed.preview.totalTwd,history.find(h=>h.asOf===asOf)?.amount)
        return { tenant: authorizedTenant, report: replayed, history: history.filter(h => h.asOf <= asOf) }
      })
    }
    const server = await startSyntheticStaffPreview({
      tenant, now: () => now, template,
      load: authorizedTenant => {
        reads++
        return loadSnapshot(authorizedTenant,now)
      },
      // Credentials are generated in memory, never accepted from query, body,
      // or role/tenant headers. The four grants have synthetic identities.
      grants: [grant,{...grant,scope:'partners:read-own'},
        {...grant,tenant:'other'},{...grant,expiresAt:now}],
    })
    let html: string
    let memberServer: Awaited<ReturnType<typeof startSyntheticMemberEarningsPreview>> | undefined
    try {
      const [staff,memberAuth,foreign,expired] = server.credentials
      const request = (authorization?: string, init?: RequestInit, suffix = '') =>
        fetch(server.url+suffix,{...init,headers:{...(authorization ? {Authorization:authorization}:{}),
          ...init?.headers}})
      for (const [auth,init,suffix,status] of [
        [undefined,undefined,'',403],
        [memberAuth,undefined,'',403],
        [foreign,undefined,'',403],
        [expired,undefined,'',403],
        [undefined,{headers:{'X-Role':'staff','X-Tenant':tenant}},'',403],
        [staff,undefined,'?tenant=other',404],
        [staff,{method:'POST',body:'{}'},'',405],
        [staff,{headers:{Origin:'https://other.invalid'}},'',403],
        [staff,{headers:{'X-Tenant':'other'}},'?asOf=0',404],
      ] as const) {
        const denied = await request(auth,init,suffix)
        assert.equal(denied.status,status)
        assert.equal(denied.headers.get('cache-control'),'no-store')
        assert.doesNotMatch(await denied.text(),/測試單|NT\$26|buyer-private|sig=/)
      }
      // Fetch normalizes Host; use a raw HTTP header test for rebinding and
      // duplicate authorization (the server must reject both).
      const raw = (headers: string[]) => new Promise<{status: number; body: string}>((resolve,reject) => {
        const req = httpRequest(server.url,{headers},res => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', chunk => body += chunk)
          res.on('end',()=>resolve({status:res.statusCode!,body}))
          res.on('error',reject)
        })
        req.on('error',reject)
        req.end()
      })
      const host = new URL(server.url).host
      for (const headers of [
        ['Host','other.invalid','Authorization',staff],
        ['Host',host,'Authorization',staff,'Authorization',memberAuth],
        ['Host',host,'Authorization','Bearer invalid-synthetic-credential'],
      ]) {
        const rejected = await raw(headers)
        assert.equal(rejected.status,403)
        assert.doesNotMatch(rejected.body,/測試單|NT\$26/)
      }
      assert.equal(reads,0)
      const page = await request(staff)
      assert.equal(page.status,200)
      assert.equal(page.headers.get('cache-control'),'no-store')
      assert.match(page.headers.get('content-security-policy')!,/frame-ancestors 'none'/)
      assert.equal(reads,1)
      html = await page.text()
      assert.equal(server.credentials.some(credential => html.includes(credential)),false)
      const repeated = await request(staff)
      assert.equal(repeated.status,200)
      assert.equal(await repeated.text(),html)
      assert.equal(reads,2)
      const otherMember = catalog.invites[1].member
      let memberNow = cutoff
      let memberReads = 0
      const memberGrant = { tenant, subject: member, scope: 'partners:read-own', expiresAt: grant.expiresAt }
      const earningsServer = await startSyntheticMemberEarningsPreview({
        tenant, now: () => memberNow,
        grants: [memberGrant, {...memberGrant,subject:otherMember}, grant],
        template: readFileSync('docs/partners/FURMOSA-Earnings-ReadOnly.html','utf8'),
        load: authorizedTenant => {
          memberReads++
          return loadSnapshot(authorizedTenant,memberNow)
        },
      })
      memberServer = earningsServer
      const [ownCredential,otherCredential,staffCredential] = earningsServer.credentials
      const earningsRequest = (authorization: string, query = '') =>
        fetch(earningsServer.url+query,{headers:{Authorization:authorization}})
      const privateEvidence = /buyer-private|external-1|member-0|member-1|DEMO26|PARTNER1|synthetic-|batch-|sig=/
      assert.equal((await earningsRequest(staffCredential)).status,403)
      assert.equal((await earningsRequest(ownCredential,'?subject='+otherMember)).status,404)
      assert.equal(memberReads,0)
      for (const [asOf,amount,date] of [[cutoff-1,0,'2026-12-24'],[cutoff,28,'2026-12-24'],[cutoff+day,26,'2026-12-25']] as const) {
        memberNow = asOf
        for (const [credential,expected] of [[ownCredential,amount],[otherCredential,0]] as const) {
          const earnings = await earningsRequest(credential)
          assert.equal(earnings.status,200)
          assert.equal(earnings.headers.get('cache-control'),'no-store')
          const body = await earnings.text()
          assert.match(body,new RegExp('<span id="amount">'+expected+'</span>'))
          assert.match(body,new RegExp('<time id="day">'+date+'</time>'))
          const heading = credential===ownCredential?(asOf===cutoff-1?'有推薦訂單尚待滿期':'目前試算結果'):'目前沒有可計試算'
          assert.match(body,new RegExp('<h2 id="heading">'+heading+'</h2>'))
          assert.doesNotMatch(body,privateEvidence)
        }
      }
      assert.equal(memberReads,6)
      // Verify HQ waiting vs matured from the same saved history.
      now = cutoff-1
      const waiting = await request(staff)
      assert.equal(waiting.status,200)
      const waitingBody=await waiting.text()
      assert.match(waitingBody,/等待交付滿 14 天/)
      assert.match(waitingBody,/data-state="hold" data-reason="WAIT"/)
      now = cutoff
      const eligible=await request(staff)
      assert.equal(eligible.status,200)
      assert.match(await eligible.text(),/data-state="ok" data-reason="TRIAL" data-twd="28"/)
      now=cutoff+day
      if(process.env.PARTNERS_BROWSER_ACCEPTANCE==='1') {
        await checkPersistedMemberBrowser(earningsServer.url,[ownCredential,otherCredential],asOf=>{memberNow=asOf})
        assert.equal(memberReads,6+18)
      }
      const memberReadsBeforeDamage=memberReads
      const rule = report.preview.orders[0].detail!.trial!.version
      const unsafeInsert = () => db.query('insert into estimate_batch values ($1,$2,$3,$4,$5,$6::jsonb)',
        [tenant,'unexpected-batch',hq,cutoff+day,rule,JSON.stringify(expectedProofs([web,refund]))])
      // A raw SQL bypass is now blocked by the database itself.
      await assert.rejects(unsafeInsert(), /estimate_batch_version_key/)
      assert.equal((await db.query('select 1 from estimate_batch')).rows.length,3)
      const afterRejectedWrite = await request(staff)
      assert.equal(afterRejectedWrite.status,200)
      assert.equal(await afterRejectedWrite.text(),html)
      assert.equal(reads,5)
      // Explicit CI Chromium mode exercises the actual read-only PGlite HTTP
      // response, not the static HTML. Each viewport opens a fresh context.
      if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
        const { checkReconciliationBrowser } = await import('./partners-browser-check.ts')
        await checkReconciliationBrowser(server.url,staff,{hold:0,ok:1,skip:0},'persisted refund')
        assert.equal(reads,8)
      }
      // Mutate only a disposable copy. The stored events and three
      // immutable estimates remain intact for subsequent reads.
      const damaged = ['owner','version','line','split'] as const
      for (const kind of damaged) {
        const copy = structuredClone(report)
        const row = copy.preview.orders[0]
        const lines = row.detail!.trial!.rows
        if (kind === 'owner') {
          row.partner = otherMember
          copy.preview.partners[0].partner = otherMember
        } else if (kind === 'version') row.sourceUpdatedAt = web.evidence.sourceUpdatedAt
        else if (kind === 'line') lines[0].id = 'wrong-line'
        else {
          lines[0].twd++
          lines[1].twd--
        }
        assert.equal(lines.reduce((sum,line) => sum + line.twd,0),26)
        reports[2] = copy
        try {
          for (const response of await Promise.all([
            request(staff),earningsRequest(ownCredential),earningsRequest(otherCredential),
          ])) {
            assert.equal(response.status,503,kind)
            const body = await response.text()
            assert.doesNotMatch(body,privateEvidence)
            assert.doesNotMatch(body,/NT\$|id="amount"|wrong-line/)
          }
        } finally { reports[2] = report }
      }
      assert.equal(await (await request(staff)).text(),html)
      assert.match(await (await earningsRequest(ownCredential)).text(),/<span id="amount">26<\/span>/)
      const beforeDamage = memberReads
      assert.equal(beforeDamage,memberReadsBeforeDamage + damaged.length*2 + 1)
      console.info('Partners integrated journey: one copied link, one HQ order, persisted 0/28/26; owner/version/line/split held on all three reads')
      const readsBeforeDamagedSnapshot = reads

      // Preserve round 22's read-side failure case: deliberately simulate
      // a legacy/damaged constraint in this disposable fixture ONLY after
      // verifying the new write guard. No real migration or writable route.
      await db.exec('alter table estimate_batch drop constraint estimate_batch_version_key')
      await unsafeInsert()
      const missing = await request(staff)
      assert.equal(missing.status,503)
      assert.doesNotMatch(await missing.text(),/NT\$26|batch-|synthetic-|digest/)
      for (const credential of [ownCredential,otherCredential]) {
        const unavailable = await earningsRequest(credential)
        assert.equal(unavailable.status,503)
        const body = await unavailable.text()
        assert.doesNotMatch(body,privateEvidence)
        assert.doesNotMatch(body,/<span id="amount">/)
      }
      assert.equal(memberReads,beforeDamage+2)
      memberNow = memberGrant.expiresAt
      assert.equal((await earningsRequest(ownCredential)).status,403)
      assert.equal(memberReads,beforeDamage+2)
      assert.deepEqual((await db.query('select amount from estimate order by as_of')).rows,
        [{amount:0},{amount:28},{amount:26}])
      now = grant.expiresAt
      assert.equal((await request(staff)).status,403)
      assert.equal(reads,readsBeforeDamagedSnapshot+1)
    } finally {
      try { await memberServer?.close() } finally { await server.close() }
    }
    await assert.rejects(fetch(server.url))
    assert.doesNotMatch(html, /buyer-private|DEMO26|sig=|member-0|https?:/)
    const { JSDOM } = createRequire(import.meta.url)('jsdom')
    const dom = new JSDOM(html, {runScripts:'outside-only'})
    try {
      const doc: Document = dom.window.document
      dom.window.eval(doc.querySelector('script')!.textContent!)
      assert.equal(doc.querySelector('#total')!.textContent,'NT$26')
      const row = doc.querySelector('details')!
      row.querySelector('summary')!.click()
      assert.equal(row.open,true)
      assert.match(row.textContent!,/NT\$28/)
      assert.match(row.textContent!,/NT\$26（差額 −2）|NT\$26（差額 -2）/)
      assert.equal(doc.querySelectorAll('details').length,1)
    } finally { dom.window.close() }
  } finally {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('distinct verified parcels may share a receipt timestamp', () => {
  const row = sample()
  const at = cutoff - 14 * day
  row.evidence.parcels = ['p','q'].map(id => ({ id, customerReceivedAt: at }))
  const amount = (t: number) => reconcileHq([{member:'A',code:'FUR001',from:0,until:null}], [row], t).preview.totalTwd
  assert.equal(amount(cutoff - 1),0)
  assert.equal(amount(cutoff),28)
})

test('cold review uses a separate unequal-price allocation counterexample', () => {
  // Separate arithmetic check, not a replacement of the copied-link journey.
  const row=sample()
  row.order={...row.order,subtotal:373,discount:27,total:433,
    items:row.order.items.map((item,i)=>({...item,subtotal:[137,263][i]}))}
  row.evidence.basket={...row.evidence.basket,merchandisePaid:37300,discount:2700,
    lines:row.evidence.basket.lines.map((line,i)=>({...line,gross:[13700,26300][i]}))}
  const twin=structuredClone(row)
  twin.evidence.source='line'
  const report=reconcileHq([{member:'A',code:'FUR001',from:0,until:null}],[twin,row,twin],cutoff)
  assert.equal(report.preview.orders.length,1)
  assert.deepEqual(report.preview.orders[0].detail?.trial?.rows,[
    {id:'a',reason:'TRIAL',twd:12},{id:'b',reason:'TRIAL',twd:24},
  ])
  assert.equal(report.preview.totalTwd,36)
  assert.deepEqual(report.preview.orders[0].detail?.allocations,[
    {id:'a',discount:925,paid:12775,shipping:0,refunded:0},
    {id:'b',discount:1775,paid:24525,shipping:0,refunded:0},
  ])
  const missingDiscount=structuredClone(row)
  missingDiscount.evidence.basket.discount=null
  const missing=reconcileHq([{member:'A',code:'FUR001',from:0,until:null}],[missingDiscount],cutoff)
  assert.deepEqual(missing.blocked,[{hqOrder:row.order.id,reasons:['HOLD_HQ_TOTAL']}])
  assert.equal(missing.preview.totalTwd,0)
  const missingGross=structuredClone(row)
  missingGross.evidence.basket.lines=missingGross.evidence.basket.lines.map((l,i)=>i===0?{...l,gross:null}:l)
  const unknown=reconcileHq([{member:'A',code:'FUR001',from:0,until:null}],[missingGross],cutoff)
  assert.deepEqual(unknown.blocked,[{hqOrder:row.order.id,reasons:['HOLD_HQ_ITEMS']}])
  assert.equal(unknown.preview.totalTwd,0)
  // A one-bit cost edit need not change the estimate: the accepted body, not
  // only the calculated amount, is covered by its own digest.
  const changed=structuredClone(row)
  changed.evidence.basket.lines=changed.evidence.basket.lines.map((l,i)=>i===0?{...l,cost:l.cost!+1}:l)
  assert.equal(reconcileHq([{member:'A',code:'FUR001',from:0,until:null}],[changed],cutoff).preview.totalTwd,36)
  assert.notEqual(canonicalDigest(row),canonicalDigest(changed))
})

test('closed isolated database yields only an authorized HQ read-unavailable code; members receive an identical generic failure', async () => {
  const db=new PGlite()
  await db.query('select 1')
  await db.close()
  const tenant='synthetic-diagnostics'
  const grant={tenant,subject:'staff-demo',scope:'partners:staff-preview',expiresAt:cutoff+1}
  const load=(tenant:string)=>readColdSnapshot(db,tenant,cutoff)
  const staff=await startSyntheticStaffPreview({tenant,now:()=>cutoff,load,
    template:readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8'),
    grants:[grant,{...grant,scope:'partners:read-own'},{...grant,tenant:'other'},{...grant,expiresAt:cutoff}]})
  const memberServer=await startSyntheticMemberEarningsPreview({tenant,now:()=>cutoff,load,
    template:readFileSync('docs/partners/FURMOSA-Earnings-ReadOnly.html','utf8'),
    grants:['member-a','member-b'].map(subject=>({tenant,subject,scope:'partners:read-own',expiresAt:cutoff+1}))})
  try {
    const read=(url:string,authorization?:string)=>fetch(url,{headers:authorization?{Authorization:authorization}:{}})
    const response=await read(staff.url,staff.credentials[0])
    assert.equal(response.status,503)
    assert.equal(response.headers.get('x-partners-preview-diagnostic'),'STAFF_READ_UNAVAILABLE')
    assert.equal(await response.text(),'測試資料暫時無法讀取（STAFF_READ_UNAVAILABLE）')
    for(const credential of [undefined,...staff.credentials.slice(1)]) {
      const denied=await read(staff.url,credential)
      assert.equal(denied.status,403)
      assert.equal(denied.headers.get('x-partners-preview-diagnostic'),null)
      assert.doesNotMatch(await denied.text(),/STAFF_|NT\$/)
    }
    for(const credential of memberServer.credentials) {
      const refused=await read(memberServer.url,credential)
      assert.equal(refused.status,503)
      assert.equal(refused.headers.get('x-partners-preview-diagnostic'),null)
      assert.equal(await refused.text(),'測試收益暫時無法讀取')
    }
  } finally {await memberServer.close();await staff.close()}
})
