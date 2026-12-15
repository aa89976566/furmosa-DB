import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { request as httpRequest } from 'node:http'
import { type StaffEstimateHistory } from '../partners/staff-reconciliation.ts'
import { startSyntheticStaffPreview } from '../partners/staff-preview-http.ts'
import { startSyntheticMemberEarningsPreview } from '../partners/member-earnings-preview.ts'
import { mkdtemp, rm } from 'node:fs/promises'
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
  create function deny_edit() returns trigger language plpgsql as $$
    begin raise exception 'immutable preview'; end $$;
  ${['invite','registration','attribution','estimate','checkout_proof','estimate_batch'].map(table =>
    'create trigger locked before update or delete or truncate on ' + table +
    ' for each statement execute function deny_edit();').join('\n')}
`

// Exact synthetic event content only. Object field order and delivery order
// are immaterial; array order inside a delivery remains part of the proof.
function eventDigest(event: PreviewCheckout) {
  const json = JSON.stringify(event, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value)
  return createHash('sha256').update(json).digest('hex')
}

test('isolated store binds verified member and revision, retains HQ refund history across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'partners-synthetic-'))
  let db = new PGlite(dir)
  try {
    await db.exec(schema)
    const { tenant, id } = article

    const digest = reviewDigest(article)
    const web = sample()
    const at = web.evidence.clicks![0].at
    const signer = createPreviewSigner(randomBytes(32))
    const session = { tenant, subject: member, scope: 'partners:share-own', expiresAt: at }
    const link = signer.issue({ tenant, catalog }, article, session, at - 1, at + 1)!
    const verified = signer.verify({ tenant, catalog }, article, link, at)
    assert.ok(verified && verified.member === member)
    const { code, url } = verified
    const click = { ...web.evidence.clicks![0], code }
    web.evidence.clicks = [click]
    assert.ok(currentShareMatches(catalog, article, member, click.at, url))
    assert.equal(currentShareMatches(catalog, article, member, click.at, url.replace(code,'PARTNER1')), false)
    const insert = 'insert into invite values ($1,$2,upper(trim($3)))'
    for (const i of catalog.invites) await db.query(insert, [tenant,i.member,i.code])
    for (const shop of [tenant,'other'])
      await assert.rejects(db.query(insert,[shop,'replacement',' demo26 ']), /unique constraint/)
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
    const save = async (rows: typeof web[], asOf: number, batchId = 'batch-' + asOf,
      events = rows.map(delivery)) => {
      const report = rehearseCheckout({ tenant, catalog }, signer.verify, events, asOf)
      if (report.blocked.length)
        throw new Error(report.blocked.flatMap(row => row.reasons).join(','))
      assert.ok(events.every(e => e.input.order.id === hq &&
        e.input.order.externalStore === externalStore && e.input.order.externalOrderId === externalOrderId &&
        e.touch?.target.id === id && e.touch.target.tenant === tenant &&
        e.touch.target.kind === article.kind && signer.verify({ tenant, catalog }, article, e.touch.url, e.touch.at)?.code === code))
      const snapshots = events.map(e => e.input)
      const [order] = report.preview.orders
      assert.equal(order.reason, 'TRIAL')
      assert.equal(order.partner, member)
      const view = memberEarnings({ scope: 'partners:read-own', subject: member, expiresAt: asOf + 1 },report,asOf)
      assert.ok(view && order.detail?.trial)
      assert.equal(report.preview.orders.length, 1)
      assert.equal(report.blocked.length, 0)
      // The replay engine validated the cumulative snapshots. Keep the latest
      // refund evidence, never buyer identities, URLs or the raw checkout.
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
      const proofs = [...new Set(events.map(e => JSON.stringify([
        e.input.evidence.source, externalStore, e.eventId, e.input.evidence.sourceUpdatedAt, eventDigest(e),
      ])))].sort()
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
          const eventArgs = [tenant,source,shop,eventId,hq,sourceAt,hash]
          await tx.query(`
            insert into checkout_proof values ($1,$2,$3,$4,$5,$6,$7)
            on conflict do nothing`, eventArgs)
          const match = await tx.query(`
            select 1 from checkout_proof where tenant=$1 and source=$2 and shop=$3 and
              event_id=$4 and hq=$5 and source_at=$6 and digest=$7`, eventArgs)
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
        return inserted.rows.length ? 'INSERTED' : 'REPLAY'
      })
    }
    const unsigned = delivery(web)
    unsigned.touch!.url = unsigned.touch!.url.split('&sig=')[0]
    await assert.rejects(save([web],cutoff,'unsigned',[unsigned]), /INVALID_SHARE_LINK/)
    const wrongBuyer = delivery(web)
    wrongBuyer.touch!.buyer = 'other-test-buyer'
    await assert.rejects(save([web],cutoff,'mismatch',[wrongBuyer]), /UNVERIFIED_BUYER/)
    assert.deepEqual((await db.query('select amount from estimate')).rows, [])
    assert.deepEqual((await db.query('select batch_id from estimate_batch')).rows, [])
    assert.deepEqual((await db.query('select event_id from checkout_proof')).rows, [])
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
    assert.equal((await db.query('select 1 from estimate_batch')).rows.length,2)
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
    await assert.rejects(db.exec('truncate estimate, estimate_batch'), /immutable preview/)
    await assert.rejects(db.exec('delete from checkout_proof'), /immutable preview/)
    await assert.rejects(db.exec('update estimate_batch set batch_id=batch_id'), /immutable preview/)
    await assert.rejects(db.exec('update invite set subject=subject'), /immutable preview/)
    await assert.rejects(db.exec('delete from estimate'), /immutable preview/)
    await db.close()
    db = new PGlite(dir)
    assert.deepEqual((await db.query('select id from sandbox_guard')).rows,[{ id: 'partners-synthetic-1' }])
    assert.equal(await save([refund,web,chat,refund],cutoff + day), 'REPLAY')
    await assert.rejects(save([refund,web],cutoff+day,'alias-after-restart'), /BATCH_CONFLICT/)
    await assert.rejects(save([moved],cutoff + day), /REFUND_HISTORY_CONFLICT/)
    const history = await db.query('select refunds from estimate order by as_of')
    assert.deepEqual(history.rows, [
      { refunds: {} }, { refunds: { r: JSON.stringify([2000,[JSON.stringify(['a',2000])]]) } },
    ])
    const batches = await db.query('select batch_id, proofs from estimate_batch order by as_of')
    const persisted = await db.query('select source, event_id, source_at::text, digest from checkout_proof order by source,source_at')
    const expectedProofs = (rows: typeof web[]) => [...new Set(rows.map(delivery).map(e =>
      JSON.stringify([e.input.evidence.source,externalStore,e.eventId,e.input.evidence.sourceUpdatedAt,eventDigest(e)])))].sort()
    assert.deepEqual(batches.rows, [
      { batch_id: 'batch-' + cutoff, proofs: expectedProofs([web,chat]) },
      { batch_id: 'batch-' + (cutoff + day), proofs: expectedProofs([web,chat,refund]) },
    ])
    assert.equal(persisted.rows.length, 3)
    const audit = JSON.stringify([batches.rows,persisted.rows])
    assert.doesNotMatch(audit, /buyer-private|sig=|DEMO26|https?:/)
    assert.deepEqual((await db.query('select source_at::text from estimate order by as_of')).rows, [
      { source_at: String(web.evidence.sourceUpdatedAt) }, { source_at: String(refund.evidence.sourceUpdatedAt) },
    ])
    const read = (subject: string) => db.query(`
      select amount, amount - lag(amount) over (partition by tenant,hq,rule order by as_of) as delta
      from estimate join attribution using (tenant,hq) join invite using (tenant,code)
      where tenant=$1 and subject=$2 order by as_of`,[tenant,subject])
    assert.deepEqual((await read(member)).rows,[{amount:28,delta:null},{amount:26,delta:-2}])
    assert.deepEqual((await read('member-1')).rows,[])
    const reports = [
      rehearseCheckout({tenant,catalog},signer.verify,[web,chat].map(delivery),cutoff),
      rehearseCheckout({tenant,catalog},signer.verify,[web,refund,chat].map(delivery),cutoff + day),
    ]
    const report = reports[1]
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
        const saved = await tx.query(`select batch_id,as_of::text,rule,proofs
          from estimate_batch where tenant=$1 and hq=$2 order by as_of`,[authorizedTenant,hq])
        const rule = report.preview.orders[0].detail!.trial!.version
        assert.deepEqual(saved.rows,[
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
        const inputs = asOf === cutoff ? [chat,web] : [chat,web,refund,refund]
        assert.deepEqual(currentReport,rehearseCheckout({tenant,catalog},signer.verify,
          inputs.map(delivery),asOf))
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
        return { tenant: authorizedTenant, report: currentReport, history: history.filter(h => h.asOf <= asOf) }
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
      for (const [asOf,amount,date] of [[cutoff,28,'2026-12-24'],[cutoff+day,26,'2026-12-25']] as const) {
        memberNow = asOf
        for (const [credential,expected] of [[ownCredential,amount],[otherCredential,0]] as const) {
          const earnings = await earningsRequest(credential)
          assert.equal(earnings.status,200)
          assert.equal(earnings.headers.get('cache-control'),'no-store')
          const body = await earnings.text()
          assert.match(body,new RegExp('<span id="amount">'+expected+'</span>'))
          assert.match(body,new RegExp('<time id="day">'+date+'</time>'))
          assert.doesNotMatch(body,privateEvidence)
        }
      }
      assert.equal(memberReads,4)
      const rule = report.preview.orders[0].detail!.trial!.version
      const unsafeInsert = () => db.query('insert into estimate_batch values ($1,$2,$3,$4,$5,$6::jsonb)',
        [tenant,'unexpected-batch',hq,cutoff+day,rule,JSON.stringify(expectedProofs([web,refund]))])
      // A raw SQL bypass is now blocked by the database itself.
      await assert.rejects(unsafeInsert(), /estimate_batch_version_key/)
      assert.equal((await db.query('select 1 from estimate_batch')).rows.length,2)
      const afterRejectedWrite = await request(staff)
      assert.equal(afterRejectedWrite.status,200)
      assert.equal(await afterRejectedWrite.text(),html)
      assert.equal(reads,3)
      // Explicit CI Chromium mode exercises the actual read-only PGlite HTTP
      // response, not the static HTML. Each viewport opens a fresh context.
      if (process.env.PARTNERS_BROWSER_ACCEPTANCE === '1') {
        const { checkReconciliationBrowser } = await import('./partners-browser-check.ts')
        await checkReconciliationBrowser(server.url,staff,{hold:0,ok:1,skip:0},'persisted refund')
        assert.equal(reads,6)
      }
      // Mutate only a disposable copy. The stored events and both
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
        reports[1] = copy
        try {
          for (const response of await Promise.all([
            request(staff),earningsRequest(ownCredential),earningsRequest(otherCredential),
          ])) {
            assert.equal(response.status,503,kind)
            const body = await response.text()
            assert.doesNotMatch(body,privateEvidence)
            assert.doesNotMatch(body,/NT\$|id="amount"|wrong-line/)
          }
        } finally { reports[1] = report }
      }
      assert.equal(await (await request(staff)).text(),html)
      assert.match(await (await earningsRequest(ownCredential)).text(),/<span id="amount">26<\/span>/)
      const beforeDamage = memberReads
      assert.equal(beforeDamage,4 + damaged.length*2 + 1)
      console.info('Partners persisted replay: owner/version/line/split held on all three reads; restored 26')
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
        [{amount:28},{amount:26}])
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
