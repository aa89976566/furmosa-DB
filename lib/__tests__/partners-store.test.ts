import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { randomBytes } from 'node:crypto'
import { createPreviewSigner } from '../partners/signed-share.ts'
import { currentShareMatches, reviewDigest } from '../partners/catalog.ts'
import { memberEarnings } from '../partners/earnings.ts'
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
    refunds jsonb not null check (jsonb_typeof(refunds) = 'object'),
    primary key (tenant, hq, as_of, rule),
    foreign key (tenant, hq) references attribution
  );
  create function deny_edit() returns trigger language plpgsql as $$
    begin raise exception 'immutable preview'; end $$;
  ${['invite','registration','attribution','estimate'].map(table =>
    'create trigger locked before update or delete or truncate on ' + table +
    ' for each statement execute function deny_edit();').join('\n')}
`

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
    const save = async (rows: typeof web[], asOf: number) => {
      const report = reconcileHq(catalog.invites, rows, asOf)
      const [order] = report.preview.orders
      assert.equal(order.partner, member)
      const view = memberEarnings({ scope: 'partners:read-own', subject: member, expiresAt: asOf + 1 },report,asOf)
      assert.ok(view && order.detail?.trial)
      assert.equal(report.preview.orders.length, 1)
      assert.equal(report.blocked.length, 0)
      assert.ok(rows.every(row => row.order.id === hq && row.order.externalStore === externalStore &&
        row.order.externalOrderId === externalOrderId))
      // The replay engine validated the cumulative snapshots. Keep the latest
      // refund evidence, never buyer identities, URLs or the raw checkout.
      const latest = rows.reduce((a,b) =>
        a.evidence.sourceUpdatedAt! > b.evidence.sourceUpdatedAt! ? a : b)
      const refunds = latest.evidence.basket.refunds
      assert.ok(refunds)
      // Scalar signatures make JSONB containment exact per ID, even for splits.
      const evidence = Object.fromEntries(refunds.map(r => [r.id, JSON.stringify([
        r.cents, r.parts.map(p => JSON.stringify([p.lineId,p.cents])).sort(),
      ])]))
      const args = [tenant,hq,asOf,order.detail.trial.version,view.estimateTwd,JSON.stringify(evidence)]
      return db.transaction(async tx => {
        const inserted = await tx.query(`
          insert into estimate values ($1,$2,$3,$4,$5,$6::jsonb)
          on conflict do nothing returning hq`, args)
        // Check both neighbours (including late backfill) and exact retries.
        // Throwing also rolls back a newly inserted inconsistent snapshot.
        const conflicts = await tx.query(`
          select 1 from estimate where tenant=$1 and hq=$2 and rule=$4 and (
            (as_of = $3 and (amount <> $5 or refunds <> $6::jsonb)) or
            (as_of < $3 and not (refunds <@ $6::jsonb)) or
            (as_of > $3 and not (refunds @> $6::jsonb))
          ) limit 1`, args)
        if (conflicts.rows.length) throw new Error('REFUND_HISTORY_CONFLICT')
        return inserted.rows.length ? 'INSERTED' : 'REPLAY'
      })
    }
    await save([web,chat],cutoff)
    await save([chat,refund,web,refund],cutoff + day)
    assert.equal(await save([web,refund,chat],cutoff + day), 'REPLAY')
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
    await assert.rejects(db.exec('truncate estimate'), /immutable preview/)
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
    const read = (subject: string) => db.query(`
      select amount, amount - lag(amount) over (partition by tenant,hq,rule order by as_of) as delta
      from estimate join attribution using (tenant,hq) join invite using (tenant,code)
      where tenant=$1 and subject=$2 order by as_of`,[tenant,subject])
    assert.deepEqual((await read(member)).rows,[{amount:28,delta:null},{amount:26,delta:-2}])
    assert.deepEqual((await read('member-1')).rows,[])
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
