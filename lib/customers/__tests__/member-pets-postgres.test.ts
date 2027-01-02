import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { PetBindingConflict, PetConflict, type LegacyMember } from '../member-pet-book';
import { transactLink, transactPets, type LinkReview, type PetIdentity } from '../member-pet-store';
import { emptyPet, type PetCommand } from '../member-pets';

// Runs the actual migration and SQL on a fresh PostgreSQL engine in memory.
// It never connects to DATABASE_URL. Only Prisma's existing Customer delegate is stubbed.
test('shared pet books in isolated PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE TABLE "Customer" (id TEXT PRIMARY KEY); INSERT INTO "Customer" VALUES (\'member\');');
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon, authenticated;');
  await db.exec(await readFile('prisma/migrations/20261228113000_shared_member_pets/migration.sql', 'utf8'));
  const line = 'test-line';
  const shop = 'gid://shopify/Customer/1001';
  const web = { shopify: shop };
  const legacy: LegacyMember = { id: 'member', updatedAt: new Date(0), petName: '小白',
    petBirthday: null, petSpecies: 'dog', petSpeciesOther: null, petAgeYears: 11, petBreed: '米克斯' };
  const list = { action: 'list' } as const;
  let changedOwner = false;
  let failBind = false;
  function atomic<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) {
    return db.transaction(async pg => {
      const query = (parts: TemplateStringsArray, ...args: unknown[]) => {
        const sql = parts.reduce((s, part, i) => s + '$' + i + part);
        if (failBind && sql.includes('UPDATE member_pet_bindings')) throw new Error('test rollback');
        return pg.query(sql, args);
      };
      return fn({
        customer: { findMany: ({ where }: { where: { lineUserId: string } }) =>
          where.lineUserId === line && !changedOwner ? [legacy] : [] },
        $queryRaw: async (parts: TemplateStringsArray, ...args: unknown[]) => (await query(parts, ...args)).rows,
        $executeRaw: async (parts: TemplateStringsArray, ...args: unknown[]) => (await query(parts, ...args)).affectedRows,
      } as unknown as Prisma.TransactionClient);
    });
  }
  const pets = (id: string | PetIdentity, cmd: PetCommand = list) => atomic(tx => transactPets(tx, id, cmd));
  const add = async (id: string | PetIdentity, name: string) => pets(id, {
    action: 'save', version: (await pets(id)).version, id: null, pet: { ...emptyPet, name },
  });
  const review = (l = line, s = shop) => atomic(tx => transactLink(tx, l, s, { action: 'review' }));
  const confirm = (r: LinkReview, l = line, s = shop) => atomic(tx => transactLink(tx, l, s, {
    action: 'confirm', consent: true, reviewedLine: r.reviewedLine!, reviewedWeb: r.reviewedWeb!,
  }));
  await t.test('reads do not create books, both tables use row-level security', async () => {
    assert.equal((await pets(line)).pets[0].estimatedAge, 11);
    assert.deepEqual((await pets(web)).pets, []);
    assert.deepEqual((await db.query('SELECT id FROM member_pet_books')).rows, []);
    const privileges = await db.query(`
      SELECT grantee FROM information_schema.role_table_grants
      WHERE table_name IN ('member_pet_books','member_pet_bindings') AND grantee IN ('anon','authenticated')
    `);
    assert.deepEqual(privileges.rows, []);
    assert.equal((await db.query("SELECT relname FROM pg_class WHERE relname IN ('member_pet_books','member_pet_bindings') AND relrowsecurity")).rows.length, 2);
  });
  await t.test('two populated books, stale review, identity switch and rollback', async () => {
    await add(web, '小白');
    const before = await review();
    await add(line, '米米');
    await assert.rejects(confirm(before), PetConflict);
    const fresh = await review();
    assert.deepEqual(fresh.plan, { kind: 'confirm', lineCount: 2, webCount: 1, sameNames: true });
    await assert.rejects(confirm(fresh, 'different'), PetConflict);
    failBind = true;
    await assert.rejects(confirm(fresh), /test rollback/);
    failBind = false;
    assert.equal((await pets(web)).pets.length, 1);
    assert.equal((await pets(line)).pets.length, 2);
    assert.equal((await confirm(fresh)).plan.kind, 'linked');
    assert.equal((await confirm(fresh)).plan.kind, 'linked');
    assert.deepEqual((await pets(web)).pets.map(p => p.name), ['小白','米米','小白']);
    assert.deepEqual(await pets(line), await pets(web));
    assert.equal((await db.query('SELECT id FROM member_pet_books')).rows.length, 1);
  });
  await t.test('cross-channel edits, stale writer, and account isolation', async () => {
    const original = await pets(web);
    const edit = { action: 'save' as const, id: original.pets[2].id, version: original.version,
      pet: { ...emptyPet, name: '小白貓', allergies: '雞肉' } };
    await pets(web, edit);
    assert.equal((await pets(line)).pets[2].allergies, '雞肉');
    await assert.rejects(pets(line, edit), PetConflict);
    await add(line, '小灰');
    assert.equal((await pets(web)).pets.at(-1)?.name, '小灰');
    assert.equal((await pets('different')).pets.length, 0);
    await assert.rejects(review('different'), PetBindingConflict);
    await assert.rejects(review(line, shop + '7'), PetBindingConflict);
    changedOwner = true;
    await assert.rejects(pets(web), PetBindingConflict);
    await assert.rejects(pets(line), PetBindingConflict);
    changedOwner = false;
  });
  await t.test('empty, web-only and LINE-only books can all link once', async () => {
    for (const suffix of ['0','1','2']) {
      const l = 'test' + suffix, s = shop + suffix;
      if (suffix === '1') await add({ shopify: s }, '兔');
      if (suffix === '2') await add(l, '貓');
      const r = await review(l, s);
      assert.equal((await confirm(r, l, s)).plan.kind, 'linked');
      assert.deepEqual(await pets(l), await pets({ shopify: s }));
      assert.equal((await pets(l)).pets.length, suffix === '0' ? 0 : 1);
    }
  });
});
