'use server';

import { Prisma } from '@prisma/client';
import { redirect } from 'next/navigation';
import { CATSHOME_FIXTURE_ENTITY, fixtureEntityId, fixtureTransition, isFixtureGroup } from '@/lib/shopify/catshome-fixture-ledger';
import { withCatshomeFixtureDb } from './fixture-data';

export async function recordCatshomeFixtureStatus(form: FormData): Promise<void> {
  const result = await withCatshomeFixtureDb(async (db,actorId) => {
    const group=form.get('group'), revision=form.get('revision'), requested=form.get('status');
    if (!isFixtureGroup(group) || typeof revision !== 'string' || !/^[0-3]$/.test(revision) || typeof requested !== 'string') return 'blocked';
    const entityId=fixtureEntityId(actorId,group);
    try {
      // Isolated append-only journal. Serializable prevents two identical
      // requests from accepting the same revision, with no automatic retry.
      return await db.$transaction(async tx => {
        const events=await tx.statusAuditLog.findMany({ where: { entityType: CATSHOME_FIXTURE_ENTITY, entityId }, take: 4 });
        const event=fixtureTransition(group,actorId,events,Number(revision),requested);
        if (!event) return 'stale';
        await tx.statusAuditLog.create({ data: { ...event, entityType: CATSHOME_FIXTURE_ENTITY, entityId, actorType: 'supervisor' } });
        return 'saved';
      }, { isolationLevel: 'Serializable' });
    } catch (error) {
      return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034' ? 'stale' : 'blocked';
    }
  });
  redirect('/orders/catshome-fixture?result='+result);
}
