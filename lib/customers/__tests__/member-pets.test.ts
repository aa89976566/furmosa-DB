import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import type { Prisma } from '@prisma/client';
import { ageLabel, emptyPet, petCommand, petSchema, PET_PHOTO_PREFIX, taipeiDay } from '../member-pets';
import { InvalidPetImage, PetBindingConflict, PetConflict, preparePetWrite, readPets,
  type LegacyMember, type PetSnapshot } from '../member-pet-book';
import { privateThumbnail, transactPets } from '../member-pet-store';
import { POST } from '@/app/api/line/liff/pets/route';

const member: LegacyMember = { id: 'm1', updatedAt: new Date(0), petName: '小丸',
  petBirthday: null, petSpecies: 'dog', petSpeciesOther: null, petAgeYears: 11, petBreed: '米克斯' };
const a = 'line-alice';
const start: PetSnapshot = { member, book: null };
const pet = { ...emptyPet, name: '小丸', species: 'rabbit', weight: '1.702', allergies: '蘋果' };
const add = { action: 'save' as const, id: null, pet, version: readPets(a, start).version };

test('only the name is required and all personal identifiers are excluded', () => {
  assert.ok(petSchema.safeParse({ ...emptyPet, name: '小白' }).success);
  for (const patch of [{ name: '   ' }, { name: 'a\nb' }, { birthday: '2021-02-29' },
    { birthday: '2900-12-01' }, { species: 'other' }, { species: 'bad' },
    { weight: '0' }, { weight: '1e2' }, { weight: '0.0001' }, { photo: 'https://example.com/p.jpg' }]) {
    assert.equal(petSchema.safeParse({ ...pet, ...patch }).success, false);
  }
  for (const patch of [{ lineUserId: a }, { customerId: 'm1' }, { email: 'x' }]) {
    assert.equal(petCommand.safeParse({ ...add, ...patch }).success, false);
    assert.equal(petCommand.safeParse({ ...add, pet: { ...pet, ...patch } }).success, false);
  }
  assert.ok(petSchema.safeParse({ ...pet, species: 'other', other: '蜜袋鼯', weight: '0.075' }).success);
});

test('age and date validation use Taiwan dates, including leap years', () => {
  assert.equal(taipeiDay(new Date('2026-12-27T16:01:00Z')), '2026-12-28');
  assert.equal(ageLabel('2020-02-29', '2024-02-29'), '4 歲');
  assert.equal(ageLabel('2014-12-29', '2026-12-28'), '11 歲 11 個月');
  assert.equal(ageLabel('2026-12-23', '2026-12-28'), '未滿 1 個月');
});

test('legacy dog and new rabbit can share a name, editing rabbit leaves legacy fields untouched', () => {
  const { book, primary } = preparePetWrite(a, start, add);
  assert.equal(primary, null);
  const state = { member, book };
  const page = readPets(a, state);
  assert.deepEqual(page.pets.map(x => x.species), ['dog','rabbit']);
  assert.equal(page.pets[0].estimatedAge, 11);
  const next = preparePetWrite(a, state, { ...add, version: page.version, id: page.pets[1].id,
    pet: { ...pet, name: '小兔' } });
  assert.equal(next.primary, null);
  assert.deepEqual(next.book.pets.map(x => x.name), ['小丸','小兔']);
  const edited = preparePetWrite(a, state, { ...add, version: page.version, id: 'primary',
    pet: { ...emptyPet, name: '小丸子', species: 'dog' } });
  assert.equal(edited.primary?.petAgeYears, 11);
  assert.equal(edited.book.pets[1].allergies, '蘋果');
  assert.equal(readPets(a, { member: { ...member, petName: 'HQ 更新' }, book }).pets[0].name, 'HQ 更新');
});

test('stale versions, unknown pets, different users and changed bindings never overwrite another record', () => {
  const { book } = preparePetWrite(a, start, add);
  assert.throws(() => preparePetWrite(a, { member, book }, add), PetConflict);
  assert.throws(() => preparePetWrite(a, { ...start, member: { ...member, updatedAt: new Date(1000) } }, add), PetConflict);
  assert.throws(() => preparePetWrite('line-bob', start, add), PetConflict);
  assert.throws(() => preparePetWrite(a, start, { ...add, id: crypto.randomUUID() }), PetConflict);
  assert.throws(() => readPets(a, { member: null, book }), PetBindingConflict);
  assert.throws(() => readPets(a, { member: { ...member, id: 'm2' }, book }), PetBindingConflict);
  assert.throws(() => readPets('', start), PetBindingConflict);
});

test('a LINE-only user can add a pet without a partner store, then keep it on linking', () => {
  const state = { member: null, book: null };
  const { book, primary } = preparePetWrite(a, state, { ...add, version: readPets(a, state).version });
  assert.equal(primary, null);
  assert.equal(book.customerId, null);
  assert.equal(readPets(a, { member, book }).pets.length, 2);
});

test('store uses only the verified subject, rejects ambiguous ownership and write races', async () => {
  let matches = [member];
  const tx = {
    customer: { findMany: ({ where }: { where: unknown }) => {
      assert.deepEqual(where, { lineUserId: a }); return matches;
    } },
    $queryRaw: (_sql: unknown, owner: string) => { assert.equal(owner, a); return []; },
    $executeRaw: (_sql: unknown, bookId: string, customerId: string) => {
      assert.match(bookId, /^[a-f0-9-]{36}$/); assert.equal(customerId, member.id); return 0;
    },
  } as unknown as Prisma.TransactionClient;
  assert.equal((await transactPets(tx, a, { action: 'list' })).pets.length, 1);
  await assert.rejects(transactPets(tx, a, add), PetConflict);
  matches = [member, member];
  await assert.rejects(transactPets(tx, a, { action: 'list' }), PetBindingConflict);
});

test('photo normalization strips metadata and rejects disguised files', async () => {
  const image = await sharp({ create: { width: 320, height: 320, channels: 3, background: '#ffda54' } })
    .withMetadata().jpeg().toBuffer();
  const result = await privateThumbnail(PET_PHOTO_PREFIX + image.toString('base64'));
  const info = await sharp(Buffer.from(result.slice(PET_PHOTO_PREFIX.length), 'base64')).metadata();
  assert.equal(info.width, 320);
  assert.equal(info.exif, undefined);
  await assert.rejects(privateThumbnail(PET_PHOTO_PREFIX + 'YWJjZA=='), InvalidPetImage);
});

test('route is off by default and rejects malformed or oversized bodies before reading the store', async () => {
  const old = process.env.MEMBER_PETS_ENABLED;
  const call = (value: string) => POST(new Request('https://example.test/api/line/liff/pets',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: value }));
  try {
    delete process.env.MEMBER_PETS_ENABLED;
    const response = await call('{}');
    assert.equal(response.status, 404);
    assert.match(response.headers.get('Cache-Control')!, /no-store/);
    process.env.MEMBER_PETS_ENABLED = 'true';
    assert.equal((await call('x'.repeat(136000))).status, 400);
    assert.equal((await call(JSON.stringify({ idToken: '', command: { action: 'list' } }))).status, 400);
    assert.equal((await call(JSON.stringify({ idToken: 'invalid', customerId: 'x', command: add }))).status, 400);
  } finally {
    if (old === undefined) delete process.env.MEMBER_PETS_ENABLED;
    else process.env.MEMBER_PETS_ENABLED = old;
  }
});
