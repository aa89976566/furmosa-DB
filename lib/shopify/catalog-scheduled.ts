import type { PrismaClient } from '@prisma/client';
import type { runCatalogAutoCreate } from './catalog-auto-create';

const ENTITY = 'catalog_auto_schedule';
const LIMIT = 2;
type Mode = 'inspect' | 'create';
type Runner = (mode: Mode, limit: number) => ReturnType<typeof runCatalogAutoCreate>;
type CatalogScheduleEnv = Record<string, string | undefined>;
type ScheduleDb = Pick<PrismaClient, '$transaction' | 'statusAuditLog'>;

/** Claim one durable slot per UTC hour, even if a cron run restarts. No new table or service. */
export async function runScheduledCatalog(db: ScheduleDb, run: Runner, env: CatalogScheduleEnv = process.env, now = new Date()) {
  if (env.SHOPIFY_CATALOG_AUTOMATION_ENABLED !== 'true') return { status: 'disabled' as const };
  const mode: Mode = env.SHOPIFY_CATALOG_AUTOMATION_MODE === 'create' ? 'create' : 'inspect';
  const slot = now.toISOString().slice(0, 13) + ':00Z';
  const claim = await db.$transaction(async tx => {
    // All scheduling instances use the same transaction-scoped lock. Never hold it during Shopify IO.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ENTITY + ':' + slot}, 0))`;
    const existing = await tx.statusAuditLog.findFirst({
      where: { entityType: ENTITY, entityId: slot }, select: { id: true },
    });
    if (existing) return false;
    await tx.statusAuditLog.create({ data: {
      entityType: ENTITY, entityId: slot, newStatus: 'STARTED', actorType: 'system',
      metadataJson: JSON.stringify({ mode, limit: LIMIT }),
    } });
    return true;
  }, { maxWait: 5_000, timeout: 10_000 });
  if (!claim) return { status: 'already_run' as const, slot };

  let result: Awaited<ReturnType<Runner>>;
  try {
    result = await run(mode, LIMIT);
  } catch {
    await db.statusAuditLog.create({ data: {
      entityType: ENTITY, entityId: slot, previousStatus: 'STARTED', newStatus: 'FAILED', actorType: 'system',
      metadataJson: JSON.stringify({ mode, reason: 'CATALOG_AUTOMATION_FAILED' }),
    } });
    // Do not thrash Shopify or retry the same hour after a failed/abandoned run.
    return { status: 'failed' as const, slot, mode, reason: 'CATALOG_AUTOMATION_FAILED' };
  }

  const reasonCounts: Record<string, number> = {};
  for (const row of result.needsAttention) reasonCounts[row.reason] = (reasonCounts[row.reason] ?? 0) + 1;
  const summary = {
    mode, stagedCount: result.stagedCount, examined: result.examined,
    createdDraft: result.rows.filter(row => row.outcome === 'created_draft').length,
    createdActive: result.rows.filter(row => row.outcome === 'created_active').length,
    reusedActive: result.rows.filter(row => row.outcome === 'reused_active').length,
    failedRows: result.rows.filter(row => row.outcome === 'needs_attention').length,
    needsAttention: result.needsAttention.length, reasonCounts, hasMore: result.hasMore,
  };
  const status = summary.failedRows > 0 ? 'partial' as const : 'finished' as const;
  await db.statusAuditLog.create({ data: {
    entityType: ENTITY, entityId: slot, previousStatus: 'STARTED', newStatus: status === 'partial' ? 'PARTIAL' : 'FINISHED', actorType: 'system',
    metadataJson: JSON.stringify(summary),
  } });
  // Only aggregated results are logged. No credentials, cost details or personal data.
  return { status, slot, ...summary };
}
