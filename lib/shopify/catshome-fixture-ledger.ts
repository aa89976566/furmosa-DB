/** Test-only status journal. These are synthetic observations, not shipment
 * commands. No real Shopify order ID, customer, tracking number or warehouse
 * movement can be represented by this fixture. */
export const CATSHOME_FIXTURE_DB = 'postgresql://ci:ci@127.0.0.1:5432/ci';
export const CATSHOME_FIXTURE_ENTITY = 'catshome_ci_group_status';
export const CATSHOME_FIXTURE_VERSION = 'synthetic-v1';
export const CATSHOME_FIXTURE_GROUPS = ['vendor-direct', 'local-warehouse'] as const;
export type FixtureGroup = typeof CATSHOME_FIXTURE_GROUPS[number];
export type FixtureStatus = 'PENDING' | 'VENDOR_ACKNOWLEDGED' | 'LOCAL_READY' | 'DISPATCH_RECORDED' | 'DELIVERY_RECORDED';
const steps: Record<FixtureGroup, readonly FixtureStatus[]> = {
  'vendor-direct': ['PENDING', 'VENDOR_ACKNOWLEDGED', 'DISPATCH_RECORDED', 'DELIVERY_RECORDED'],
  'local-warehouse': ['PENDING', 'LOCAL_READY', 'DISPATCH_RECORDED', 'DELIVERY_RECORDED'],
};

/** Match the existing disposable browser-test database exactly. No preview,
 * production or arbitrary database—even with CI=true—is permitted. */
export function isCatshomeStatusFixtureEnabled(env: Record<string, string | undefined>): boolean {
  return env.CI === 'true' && env.DATABASE_URL === CATSHOME_FIXTURE_DB && env.DIRECT_URL === CATSHOME_FIXTURE_DB
    && !env.VERCEL_ENV && !env.VERCEL && !env.RAILWAY_ENVIRONMENT_NAME && !env.RAILWAY_PROJECT_ID && !env.RAILWAY_ENVIRONMENT_ID && !env.RAILWAY_SERVICE_ID;
}

export function isFixtureGroup(value: unknown): value is FixtureGroup {
  return typeof value === 'string' && CATSHOME_FIXTURE_GROUPS.some(group => group === value);
}
export function fixtureEntityId(actorId: string, group: FixtureGroup): string {
  return `${CATSHOME_FIXTURE_VERSION}:${actorId}:${group}`;
}
export type FixtureEvent = { previousStatus: string | null; newStatus: string; actorId: string | null; metadataJson: string | null };
export type FixtureProgress = { revision: number; status: FixtureStatus; next: FixtureStatus | null };

/** A bounded journal with an exact group, source fixture version and revision.
 * Reject malformed history, duplicates, cross-group or wrong-actor events. */
export function fixtureProgress(group: FixtureGroup, actorId: string, events: readonly FixtureEvent[]): FixtureProgress | null {
  const sequence = steps[group];
  if (events.length > sequence.length - 1) return null;
  const parsed: Array<{ revision: number; event: FixtureEvent }> = [];
  for (const event of events) {
    let m: Record<string, unknown>;
    try { m = JSON.parse(event.metadataJson ?? 'null'); } catch { return null; }
    if (!m || typeof m !== 'object' || m.version !== CATSHOME_FIXTURE_VERSION || m.group !== group
      || typeof m.revision !== 'number' || !Number.isSafeInteger(m.revision) || m.revision < 1
      || event.actorId !== actorId) return null;
    parsed.push({ revision: m.revision, event });
  }
  parsed.sort((a,b) => a.revision-b.revision);
  for (let i=0; i<parsed.length; i++) {
    const row=parsed[i];
    if (row.revision !== i+1 || row.event.previousStatus !== sequence[i] || row.event.newStatus !== sequence[i+1]) return null;
  }
  const revision=parsed.length;
  return { revision, status: sequence[revision], next: sequence[revision+1] ?? null };
}

/** Pure compare-and-set transition; callers must store it transactionally.
 * Replaying a form or trying to skip a stage cannot create a new event. */
export function fixtureTransition(group: FixtureGroup, actorId: string, events: readonly FixtureEvent[], expectedRevision: number, requestedStatus: unknown): FixtureEvent | null {
  const current=fixtureProgress(group,actorId,events);
  if (!current || current.revision !== expectedRevision || !current.next || current.next !== requestedStatus) return null;
  return { previousStatus: current.status, newStatus: current.next, actorId,
    metadataJson: JSON.stringify({ version: CATSHOME_FIXTURE_VERSION, group, revision: current.revision+1 }) };
}
