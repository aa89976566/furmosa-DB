import test from 'node:test';
import assert from 'node:assert/strict';
import { combineConfirmedPets, planPetLink } from '../member-pet-link';
import { emptyPet, petCommand, petChoiceLabel, PET_LIMIT } from '../member-pets';
import { readPets, preparePetWrite } from '../member-pet-book';

const first = { ...emptyPet, id: 'primary', name: '酷迪', species: 'dog', estimatedAge: 11, allergies: '雞肉' };
const second = { ...first, id: crypto.randomUUID(), species: 'rabbit', estimatedAge: null, allergies: '蘋果' };
const check = { binding: 'new' as const, consent: true, currentWeb: 'a', reviewedWeb: 'a', currentLine: 'b', reviewedLine: 'b' };

test('only preview counts before consent, never overwrite a namesake or allergies', () => {
  assert.deepEqual(planPetLink([first], [second], 'new'),
    { kind: 'confirm', webCount: 1, lineCount: 1, sameNames: true });
  assert.equal(combineConfirmedPets([first], [second], { ...check, consent: false }), null);
  const book = combineConfirmedPets([first], [second], check);
  assert.deepEqual(book?.map(p => [p.species, p.allergies]), [['dog', '雞肉'], ['rabbit', '蘋果']]);
  assert.deepEqual(combineConfirmedPets([], [second], check), [second]);
  assert.deepEqual(combineConfirmedPets([first], [], check), [first]);
});

test('reject stale review, conflicting identities, repeated binding, duplicate IDs and overflow', () => {
  for (const change of [{ currentWeb: 'other' }, { currentLine: 'other' }, { currentLine: '' },
    { binding: 'linked' as const }, { binding: 'conflict' as const }]) {
    assert.equal(combineConfirmedPets([first], [second], { ...check, ...change }), null);
  }
  assert.equal(combineConfirmedPets([second], [second], check), null);
  assert.equal(combineConfirmedPets([], [first], check), null);
  const many = Array.from({ length: PET_LIMIT }, () => ({ ...second, id: crypto.randomUUID() }));
  assert.deepEqual(planPetLink([first], many, 'new'), { kind: 'blocked', reason: 'capacity' });
  assert.equal(combineConfirmedPets([first], many, check), null);
  assert.equal(combineConfirmedPets([], many, check)?.length, PET_LIMIT);
});

test('older, adopted and exotic pets can have an estimated age without assigning a birthday', () => {
  const state = { member: null, book: null };
  const add = { action: 'save' as const, id: null, pet: { ...emptyPet, name: '小龜', species: 'other', other: '陸龜' },
    version: readPets('a', state).version, estimatedAge: 32 };
  assert.ok(petCommand.safeParse(add).success);
  const { book } = preparePetWrite('a', state, add);
  assert.equal(book.pets[0].estimatedAge, 32);
  assert.equal(book.pets[0].birthday, '');
  for (const estimatedAge of [201, -2, 1.5, '2']) assert.ok(!petCommand.safeParse({ ...add, estimatedAge }).success);
  assert.ok(!petCommand.safeParse({ ...add, pet: { ...add.pet, birthday: '2012-11-11' } }).success);
  const clear = preparePetWrite('a', { ...state, book }, { ...add, estimatedAge: null,
    id: book.pets[0].id, version: readPets('a', { ...state, book }).version });
  assert.equal(clear.book.pets[0].estimatedAge, null);
});

test('namesakes are distinguished by kind, numbering only within the same group', () => {
  const third = { ...first, id: crypto.randomUUID() };
  const group = [first, second, third];
  assert.deepEqual(group.map(p => petChoiceLabel(p, group)), ['酷迪・犬・1', '酷迪・兔', '酷迪・犬・2']);
  assert.equal(petChoiceLabel(first, [first]), '酷迪');
  assert.equal(petChoiceLabel(second, [first, second]), '酷迪・兔');
});
