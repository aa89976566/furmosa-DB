import { createHash, randomUUID } from 'node:crypto';
import type { Customer } from '@prisma/client';
import { emptyPet, PET_LIMIT, type MemberPet, type PetCommand, type PetList } from './member-pets';

export class PetConflict extends Error {}
export class PetBindingConflict extends Error {}
export class InvalidPetImage extends Error {}

export type LegacyMember = Pick<Customer, 'id' | 'updatedAt' | 'petName' | 'petBirthday' |
  'petAgeYears' | 'petSpecies' | 'petSpeciesOther' | 'petBreed'>;

export type StoredBook = {
  customerId: string | null;
  revision: string;
  pets: MemberPet[];
};

export type PetSnapshot = { member: LegacyMember | null; book: StoredBook | null };
export type PetWrite = {
  book: StoredBook;
  primary: Omit<LegacyMember, 'id' | 'updatedAt'> | null;
};

function withLegacy(member: LegacyMember, pet?: MemberPet): MemberPet {
  return {
    ...emptyPet, ...pet, id: 'primary',
    name: member.petName ?? '', species: member.petSpecies ?? '', other: member.petSpeciesOther ?? '',
    breed: member.petBreed ?? '', estimatedAge: member.petAgeYears,
    birthday: member.petBirthday?.toISOString().slice(0, 10) ?? '',
  };
}

export function readPets(subject: string, { member, book }: PetSnapshot): PetList {
  if (!subject.trim() || (book?.customerId && book.customerId !== member?.id)) {
    throw new PetBindingConflict();
  }
  const pets = [...(book?.pets ?? [])];
  const primary = pets.findIndex(p => p.id === 'primary');
  if (primary >= 0) {
    if (!member || !book?.customerId) throw new PetBindingConflict();
    pets[primary] = withLegacy(member, pets[primary]);
  } else if (member && (member.petName || member.petBirthday || member.petSpecies ||
      member.petBreed || member.petSpeciesOther || member.petAgeYears != null)) {
    pets.unshift(withLegacy(member));
  }
  // An edit requires the same LINE identity, HQ binding, HQ update and pet revision.
  const version = createHash('sha256')
    .update(JSON.stringify([subject, member?.id, member?.updatedAt, book?.revision])).digest('hex');
  return { version, pets };
}

export function preparePetWrite(subject: string, state: PetSnapshot,
  command: Extract<PetCommand, { action: 'save' }>): PetWrite {
  const { member } = state;
  const { version, pets } = readPets(subject, state);
  if (command.version !== version) throw new PetConflict();
  const index = pets.findIndex(p => p.id === command.id);
  if (command.id !== null && index < 0) throw new PetConflict();
  if (command.id === null && pets.length >= PET_LIMIT) throw new PetConflict();

  // An independent LINE profile created before HQ registration stays independent.
  // Never infer that two pets with the same name are the same animal.
  const id = command.id ?? (member && !pets.some(p => p.id === 'primary') ? 'primary' : randomUUID());
  const data = command.pet;
  // Older clients omit the estimate. Preserve their existing value on unrelated edits.
  const estimatedAge = data.birthday ? null : command.estimatedAge !== undefined
    ? command.estimatedAge : index >= 0 && !pets[index].birthday ? pets[index].estimatedAge : null;
  const updated = { ...data, id, estimatedAge };
  if (index >= 0) pets[index] = updated;
  else if (id === 'primary') pets.unshift(updated);
  else pets.push(updated);

  const primary = id === 'primary' && member ? {
    petName: data.name, petSpecies: data.species || null, petSpeciesOther: data.other || null,
    petBreed: data.breed || null, petAgeYears: estimatedAge,
    petBirthday: data.birthday === member.petBirthday?.toISOString().slice(0, 10)
      ? member.petBirthday : data.birthday ? new Date(data.birthday + 'T12:00:00Z') : null,
  } : null;
  return {
    book: { customerId: member?.id ?? null, revision: randomUUID(), pets },
    primary,
  };
}
