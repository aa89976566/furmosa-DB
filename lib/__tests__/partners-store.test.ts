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
    amount integer not null check (amount >= 0), primary key (tenant, hq, as_of, rule),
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
      const args = [tenant,hq,asOf,order.detail.trial.version,view.estimateTwd]
      await db.query('insert into estimate values ($1,$2,$3,$4,$5) on conflict do nothing', args)
      const stored = await db.query('select amount from estimate where tenant=$1 and hq=$2 and as_of=$3 and rule=$4',args.slice(0,4))
      assert.deepEqual(stored.rows, [{ amount: view.estimateTwd }])
    }
    await save([web,chat],cutoff)
    await save([chat,refund,web,refund],cutoff + day)
    await save([web,refund,chat],cutoff + day)
    await assert.rejects(db.exec('update invite set subject=subject'), /immutable preview/)
    await assert.rejects(db.exec('delete from estimate'), /immutable preview/)
    await db.close()
    db = new PGlite(dir)
    assert.deepEqual((await db.query('select id from sandbox_guard')).rows,[{ id: 'partners-synthetic-1' }])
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
