import { PrismaClient } from '@prisma/client';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { CATSHOME_FIXTURE_DB, isCatshomeStatusFixtureEnabled } from '@/lib/shopify/catshome-fixture-ledger';

/** Never use the shared application DB client for fixture journal writes.
 * Construct the client with an explicit disposable database URL, after flags
 * are checked and the actor's real CI admin session is verified. */
export async function withCatshomeFixtureDb<T>(run: (db: PrismaClient, actorId: string) => Promise<T>): Promise<T> {
  if (!isCatshomeStatusFixtureEnabled(process.env)) notFound();
  const actor = await getCurrentUser();
  if (!actor || actor.role !== 'admin') notFound();
  const db = new PrismaClient({ datasources: { db: { url: CATSHOME_FIXTURE_DB } } });
  try {
    if ((await db.user.findUnique({ where: { id: actor.userId }, select: { role: true } }))?.role !== 'admin') notFound();
    return await run(db,actor.userId);
  } finally { await db.$disconnect(); }
}
