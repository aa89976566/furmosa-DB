import type { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { InvalidPetImage, PetBindingConflict, PetConflict, preparePetWrite, readPets,
  type PetSnapshot, type StoredBook } from './member-pet-book';
import { PET_PHOTO_PREFIX, type PetCommand, type PetList } from './member-pets';

// Validate the persisted shape separately. Legacy HQ pets need not have names.
const persistedPets = z.array(z.object({
  id: z.union([z.literal('primary'), z.string().uuid()]), name: z.string(), species: z.string(),
  other: z.string(), breed: z.string(), birthday: z.string(), weight: z.string(), allergies: z.string(),
  estimatedAge: z.number().nullable(),
  photo: z.union([z.literal(''), z.string().startsWith(PET_PHOTO_PREFIX).max(110000)]),
}).strict());

export async function privateThumbnail(value: string) {
  if (!value) return '';
  try {
    const bytes = Buffer.from(value.slice(PET_PHOTO_PREFIX.length), 'base64');
    const source = sharp(bytes, { limitInputPixels: 320 * 320, failOn: 'warning' });
    const meta = await source.metadata();
    if (meta.format !== 'jpeg' || meta.width !== 320 || meta.height !== 320) throw new InvalidPetImage();
    // Decode and re-encode. No EXIF, location, original filename, public URL or tracking request.
    const normalized = await source.rotate().jpeg({ quality: 78 }).toBuffer();
    const result = PET_PHOTO_PREFIX + normalized.toString('base64');
    if (result.length > 110000) throw new InvalidPetImage();
    return result;
  } catch { throw new InvalidPetImage(); }
}

export async function transactPets(tx: Prisma.TransactionClient, subject: string, command: PetCommand): Promise<PetList> {
  const members = await tx.customer.findMany({
    where: { lineUserId: subject }, take: 2,
    select: { id: true, updatedAt: true, petName: true, petBirthday: true,
      petSpecies: true, petSpeciesOther: true, petAgeYears: true, petBreed: true },
  });
  if (members.length > 1) throw new PetBindingConflict();
  const [book] = await tx.$queryRaw<StoredBook[]>`
    SELECT customer_id AS "customerId", revision, pets
    FROM member_pet_books WHERE line_user_id = ${subject}
  `;
  const state: PetSnapshot = { member: members[0] ?? null,
    book: book ? { ...book, pets: persistedPets.parse(book.pets) } : null };
  if (command.action === 'list') return readPets(subject, state);

  const next = preparePetWrite(subject, state, command);
  const { customerId, revision, pets } = next.book;
  const json = JSON.stringify(pets);
  const changed = book
    ? await tx.$executeRaw`
        UPDATE member_pet_books SET customer_id = ${customerId}, revision = ${revision},
          pets = ${json}::jsonb, updated_at = NOW()
        WHERE line_user_id = ${subject} AND revision = ${book.revision}
      `
    : await tx.$executeRaw`
        INSERT INTO member_pet_books (line_user_id, customer_id, revision, pets)
        VALUES (${subject}, ${customerId}, ${revision}, ${json}::jsonb)
        ON CONFLICT (line_user_id) DO NOTHING
      `;
  if (changed !== 1) throw new PetConflict();

  let member = state.member;
  if (member && next.primary) {
    const updatedAt = new Date();
    const result = await tx.customer.updateMany({
      where: { id: member.id, lineUserId: subject, updatedAt: member.updatedAt },
      data: { ...next.primary, updatedAt },
    });
    if (result.count !== 1) throw new PetConflict();
    member = { ...member, ...next.primary, updatedAt };
  }
  return readPets(subject, { book: next.book, member });
}

export async function runPetCommand(subject: string, input: PetCommand): Promise<PetList> {
  if (!subject.trim()) throw new PetBindingConflict();
  const command = input.action === 'save' && input.pet.photo
    ? { ...input, pet: { ...input.pet, photo: await privateThumbnail(input.pet.photo) } } : input;
  try {
    return await prisma.$transaction(tx => transactPets(tx, subject, command), { isolationLevel: 'Serializable' });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'P2034') throw new PetConflict();
    throw error;
  }
}
