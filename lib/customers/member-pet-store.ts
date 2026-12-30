import { randomUUID } from 'node:crypto';
import { combineConfirmedPets, planPetLink, type LinkPlan } from './member-pet-link';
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

export type PetIdentity = { line: string } | { shopify: string };
type Row = StoredBook & { id: string; line: string | null; shopify: string | null };
type Snapshot = PetSnapshot & {
  book: Row | null; line: string | null; shopify: string | null; subject: string;
};
type Tx = Prisma.TransactionClient;
export type LinkInput =
  | { action: 'review' }
  | { action: 'confirm'; consent: true; reviewedLine: string; reviewedWeb: string };
export type LinkReview = { plan: LinkPlan; reviewedLine?: string; reviewedWeb?: string };

// Identity originates only from a successfully verified provider response.
async function snapshot(tx: Tx, auth: PetIdentity): Promise<Snapshot> {
  const lineId = 'line' in auth ? auth.line : null;
  const shopId = 'shopify' in auth ? auth.shopify : null;
  if (lineId !== null ? !lineId.trim() || shopId !== null :
      !shopId || !/^gid:\/\/shopify\/Customer\/\d+$/.test(shopId)) throw new PetBindingConflict();
  const [book] = await tx.$queryRaw<Row[]>`
    SELECT b.id, b.customer_id AS "customerId", b.revision, b.pets,
           i.line_user_id AS line, i.shopify_customer_id AS shopify
    FROM member_pet_bindings i JOIN member_pet_books b ON b.id = i.book_id
    WHERE i.line_user_id = ${lineId} OR i.shopify_customer_id = ${shopId}
  `;
  const line = book?.line ?? lineId;
  const shopify = book?.shopify ?? shopId;
  const members = line ? await tx.customer.findMany({
    where: { lineUserId: line }, take: 2,
    select: { id: true, updatedAt: true, petName: true, petBirthday: true,
      petSpecies: true, petSpeciesOther: true, petAgeYears: true, petBreed: true },
  }) : [];
  if (members.length > 1 || (book?.customerId && book.customerId !== members[0]?.id))
    throw new PetBindingConflict();
  return { member: members[0] ?? null, line, shopify, subject: line ?? 'shopify:' + shopify,
    book: book ? { ...book, pets: persistedPets.parse(book.pets) } : null };
}

function changed(n: number) {
  if (n !== 1) throw new PetConflict();
}

async function persist(tx: Tx, state: Snapshot, next: StoredBook) {
  const { customerId, revision } = next;
  const pets = JSON.stringify(next.pets);
  const { line, shopify, book } = state;
  if (book) {
    changed(await tx.$executeRaw`
      UPDATE member_pet_books SET customer_id = ${customerId}, revision = ${revision},
        pets = ${pets}::jsonb, updated_at = NOW()
      WHERE id = ${book.id} AND revision = ${book.revision}
    `);
    return book.id;
  }
  const id = randomUUID();
  changed(await tx.$executeRaw`
    INSERT INTO member_pet_books (id, customer_id, revision, pets)
    VALUES (${id}, ${customerId}, ${revision}, ${pets}::jsonb)
  `);
  changed(await tx.$executeRaw`
    INSERT INTO member_pet_bindings (book_id, line_user_id, shopify_customer_id, linked_at)
    VALUES (${id}, ${line}, ${shopify}, ${line && shopify ? new Date() : null})
  `);
  return id;
}

export async function transactPets(tx: Tx, identity: PetIdentity | string, command: PetCommand):
    Promise<PetList & { linked: boolean }> {
  const state = await snapshot(tx, typeof identity === 'string' ? { line: identity } : identity);
  const { line, shopify, subject } = state;
  const linked = Boolean(line && shopify);
  if (command.action === 'list') return { ...readPets(subject, state), linked };
  const next = preparePetWrite(subject, state, command);
  await persist(tx, state, next.book);
  let member = state.member;
  if (member && next.primary && line) {
    const updatedAt = new Date();
    const result = await tx.customer.updateMany({
      where: { id: member.id, lineUserId: line, updatedAt: member.updatedAt },
      data: { ...next.primary, updatedAt },
    });
    changed(result.count);
    member = { ...member, ...next.primary, updatedAt };
  }
  return { ...readPets(subject, { book: next.book, member }), linked };
}

export async function transactLink(tx: Tx, line: string, shopify: string, input: LinkInput): Promise<LinkReview> {
  const left = await snapshot(tx, { line });
  const right = await snapshot(tx, { shopify });
  if (left.shopify || right.line) {
    if (left.shopify !== shopify || right.line !== line || !left.book || left.book.id !== right.book?.id)
      throw new PetBindingConflict();
    return { plan: { kind: 'linked' } };
  }
  const a = readPets(left.subject, left);
  const b = readPets(right.subject, right);
  const plan = planPetLink(a.pets, b.pets, 'new');
  if (input.action === 'review') return plan.kind === 'confirm'
    ? { plan, reviewedLine: a.version, reviewedWeb: b.version } : { plan };
  const pets = combineConfirmedPets(a.pets, b.pets,
    { ...input, binding: 'new', currentLine: a.version, currentWeb: b.version });
  if (!pets) throw new PetConflict();

  // Reuse a single existing book wherever possible. If there are two, move all
  // entries first, then retire only the redundant container in the same transaction.
  const next = { revision: randomUUID(), customerId: left.member?.id ?? null, pets };
  if (!left.book && !right.book) {
    await persist(tx, { ...left, shopify }, next);
  } else {
    const target = left.book ? left : right;
    const id = await persist(tx, target, next);
    if (left.book && right.book) {
      changed(await tx.$executeRaw`
        DELETE FROM member_pet_books b USING member_pet_bindings i
        WHERE b.id = ${right.book.id} AND b.revision = ${right.book.revision}
          AND i.book_id = b.id AND i.line_user_id IS NULL AND i.shopify_customer_id = ${shopify}
      `);
    }
    changed(await tx.$executeRaw`
      UPDATE member_pet_bindings SET line_user_id = ${line}, shopify_customer_id = ${shopify}, linked_at = NOW()
      WHERE book_id = ${id} AND linked_at IS NULL
        AND ((line_user_id = ${line} AND shopify_customer_id IS NULL)
          OR (shopify_customer_id = ${shopify} AND line_user_id IS NULL))
    `);
  }
  return { plan: { kind: 'linked' } };
}

async function atomic<T>(fn: (tx: Tx) => Promise<T>) {
  try {
    return await prisma.$transaction(fn, { isolationLevel: 'Serializable' });
  } catch (error) {
    const e = error as { code?: string; meta?: { code?: string } };
    if (['P2002','P2034'].includes(e?.code ?? '') ||
        ['23505','40001','40P01'].includes(e?.meta?.code ?? '')) throw new PetConflict();
    throw error;
  }
}

export function linkPetAccounts(line: string, shopify: string, input: LinkInput) {
  return atomic(tx => transactLink(tx, line, shopify, input));
}

export async function runPetCommand(identity: PetIdentity | string, input: PetCommand) {
  const command = input.action === 'save' && input.pet.photo
    ? { ...input, pet: { ...input.pet, photo: await privateThumbnail(input.pet.photo) } } : input;
  return atomic(tx => transactPets(tx, identity, command));
}
