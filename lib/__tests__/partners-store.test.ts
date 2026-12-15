import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { readStaffPreview, type StaffEstimateHistory } from '../partners/staff-reconciliation.ts'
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
    await save([web,chat],cutoff)
    await save([chat,refund,web,refund],cutoff + day)
    assert.equal(await save([web,refund,chat],cutoff + day), 'REPLAY')
    // Same result does not make a different batch or changed event equivalent.
    await assert.rejects(save([refund,web],cutoff + day), /BATCH_CONFLICT/)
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
    const report = rehearseCheckout({tenant,catalog},signer.verify,[web,refund,chat].map(delivery),cutoff + day)
    const template = readFileSync('docs/partners/FURMOSA-Reconciliation.html','utf8')
    const grant = { tenant, subject: 'staff-demo', scope: 'partners:staff-preview', expiresAt: cutoff + day + 1 }
    const page = await readStaffPreview(grant,tenant,cutoff + day,async authorizedTenant => {
      const rows = await db.query<Omit<StaffEstimateHistory,'asOf'|'sourceUpdatedAt'> & {
        asOf: string; sourceUpdatedAt: string
      }>(`select tenant,hq as "hqOrder",as_of::text as "asOf",
         source_at::text as "sourceUpdatedAt",rule,amount from estimate where tenant=$1 and hq=$2
         order by as_of`,[authorizedTenant,hq])
      return { tenant: authorizedTenant,report,history: rows.rows.map(h => ({
        ...h, asOf: Number(h.asOf), sourceUpdatedAt: Number(h.sourceUpdatedAt),
      })) }
    },template)
    assert.equal(page.status,200)
    const html = await page.text()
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
