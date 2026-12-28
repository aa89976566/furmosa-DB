import type { PrismaClient, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { loadShopifyCatalogAudit } from './catalog-sync-service';
import type { CatalogSyncPlan } from './catalog-sync';
import { catalogAutoCreateProfile } from './catalog-auto-profile';
import { createCandidateInTransaction } from './catalog-candidate-create';
import { candidateResolutionFingerprint, canonicalShopifyVariantId, normalizeCandidateSku } from './catalog-candidate-resolution';
import { shopifyAdminAuthConfigFromEnv } from './admin-access-token';
import { missingProfileReason, type ExistingRegistration } from './catalog-registration';

/** Unlike the full manual audit, a scoped worker must never close unrelated candidates. */
export async function stageAutoCandidates(tx: Prisma.TransactionClient, input: { plan: CatalogSyncPlan; fingerprint: string; actorId: string }) {
  const rows = input.plan.unmatchedShopifyVariants;
  if (rows.length > 500) throw new Error('CATALOG_STAGE_LIMIT');
  // Repeated hourly scans should not pay for one round-trip per unchanged row.
  const seenAt = new Date();
  const existing = await tx.shopifyCatalogCandidate.findMany({
    where: { shopifyVariantId: { in: rows.map(row => row.variantId) } },
    select: { shopifyVariantId: true, productTitle: true, variantTitle: true, sku: true, price: true, shopifyStatus: true },
  });
  const byId = new Map(existing.map(row => [row.shopifyVariantId, row]));
  const unchanged: string[] = [];
  for (const row of rows) {
    const fields = { productTitle: row.productTitle, variantTitle: row.variantTitle, sku: row.sku, price: row.price, shopifyStatus: row.productStatus };
    const prior = byId.get(row.variantId);
    if (prior && prior.productTitle === fields.productTitle && prior.variantTitle === fields.variantTitle &&
        prior.sku === fields.sku && Number(prior.price) === fields.price && prior.shopifyStatus === fields.shopifyStatus) {
      unchanged.push(row.variantId);
      continue;
    }
    await tx.shopifyCatalogCandidate.upsert({ where: { shopifyVariantId: row.variantId },
      create: { ...fields, shopifyProductId: row.productId, shopifyVariantId: row.variantId },
      update: { ...fields, lastSeenAt: seenAt },
    });
  }
  // Update only the observation timestamp, never resolution, links or manual notes.
  if (unchanged.length) await tx.shopifyCatalogCandidate.updateMany({
    where: { shopifyVariantId: { in: unchanged } }, data: { lastSeenAt: seenAt },
  });
  return { runId: randomUUID(), candidateCount: rows.length, closedCount: 0, reopenedCount: 0 };
}


/** Close only a pending observation of a binding which already exists. This
 * does not create a link, change product status, or reopen a manual decision.
 * Re-read all exact ID/SKU claims inside the bounded serializable transaction. */
export async function reconcileRegisteredCandidate(tx: Prisma.TransactionClient, candidateId: string, registered: ExistingRegistration) {
  if (registered.state !== 'active') return false;
  const candidate = await tx.shopifyCatalogCandidate.findUnique({ where: { id: candidateId } });
  if (!candidate || candidate.resolution !== 'pending' || candidate.shopifyStatus !== 'ACTIVE' ||
      candidate.shopifyProductId !== registered.productId || candidate.shopifyVariantId !== registered.variantId ||
      normalizeCandidateSku(candidate.sku) !== normalizeCandidateSku(registered.sku)) return false;
  const variantId = canonicalShopifyVariantId(registered.variantId);
  const claims = await tx.productPriceTier.findMany({ where: { status: { not: 'archived' }, OR: [
    { shopifyVariantId: { in: [registered.variantId, variantId] } },
    { sku: { equals: registered.sku, mode: 'insensitive' } },
    { shopifySku: { equals: registered.sku, mode: 'insensitive' } },
  ] }, select: { id: true, productId: true, status: true, shopifySku: true, shopifyVariantId: true, product: { select: { status: true } } } });
  if (claims.length !== 1) return false;
  const claim = claims[0]!;
  if (claim.id !== registered.tierId || claim.productId !== registered.hqProductId ||
      claim.status !== 'active' || claim.product.status !== 'active' ||
      !claim.shopifyVariantId || canonicalShopifyVariantId(claim.shopifyVariantId) !== variantId ||
      normalizeCandidateSku(claim.shopifySku) !== normalizeCandidateSku(registered.sku)) return false;
  const updated = await tx.shopifyCatalogCandidate.updateMany({
    where: { id: candidateId, resolution: 'pending', shopifyVariantId: registered.variantId, sku: candidate.sku },
    data: { resolution: 'linked', linkedProductId: claim.productId, linkedTierId: claim.id,
      resolvedAt: new Date(), resolvedById: 'catalog-auto-create' },
  });
  if (updated.count !== 1) return false;
  await tx.statusAuditLog.create({ data: {
    entityType: 'shopify_catalog_candidate', entityId: candidateId, previousStatus: 'pending', newStatus: 'linked',
    actorType: 'system', actorId: 'catalog-auto-create', metadataJson: JSON.stringify({
      reason: 'EXISTING_EXACT_BINDING', productId: claim.productId, tierId: claim.id, shopifyVariantId: registered.variantId,
    }),
  } });
  return true;
}

/** Bounded poller. Stages incomplete products for review and may activate only explicitly opted-in, newly created, single-variant products. Never writes inventory or orders. */
export async function runCatalogAutoCreate(db: PrismaClient, mode: 'inspect' | 'create' = 'inspect', limit = 10,
  deps: { loadAudit: (db: PrismaClient) => Promise<Omit<Awaited<ReturnType<typeof loadShopifyCatalogAudit>>, 'registrations'> & { registrations?: ExistingRegistration[] }>;
    domain: () => string; stage: typeof stageAutoCandidates; create: typeof createCandidateInTransaction } = { loadAudit: loadShopifyCatalogAudit, domain: () => shopifyAdminAuthConfigFromEnv().domain,
    stage: stageAutoCandidates, create: createCandidateInTransaction }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('INVALID_CATALOG_BATCH_LIMIT');
  if (mode !== 'inspect' && mode !== 'create') throw new Error('INVALID_CATALOG_MODE');
  const audit = await deps.loadAudit(db);
  const domain = deps.domain();
  const rows: Array<{ variantId: string; outcome: string; reason?: string }> = [];
  const neededProductIds = new Set(audit.plan.unmatchedShopifyVariants.map(row => row.productId));
  const profiles = new Map(audit.shopifyProducts.filter(product => neededProductIds.has(product.id))
    .map(product => [product.id, catalogAutoCreateProfile(product, audit.shopifyProducts)]));
  const eligible = audit.shopifyProducts.filter(product => profiles.get(product.id)?.ok);
  // No partial creation when any identity conflict involves this product or its variants.
  const existingProducts = await db.product.findMany({ where: { status: { in: ['active', 'draft'] } }, select: { id: true, name: true } });
  const previousBindings = await db.shopifyCatalogCandidate.findMany({ where: { resolution: { in: ['created', 'linked'] }, linkedProductId: { not: null } }, select: { shopifyProductId: true, linkedProductId: true } });
  const safeProducts = eligible.filter(product => !existingProducts.some(existing =>
    existing.name.trim().toLowerCase() === product.title.trim().toLowerCase() &&
    !previousBindings.some(binding => binding.shopifyProductId === product.id && binding.linkedProductId === existing.id)) && !audit.plan.conflicts.some(conflict =>
    conflict.ids.some(id => id === product.id || product.variants.some(variant => variant.id === id))));
  const pending = audit.plan.unmatchedShopifyVariants.filter(row => safeProducts.some(product => product.id === row.productId));
  const needsAttention: Array<{ productId: string; reason: string }> = audit.shopifyProducts.filter(product => neededProductIds.has(product.id) && !safeProducts.includes(product))
    .map(product => { const config = profiles.get(product.id)!; return { productId: product.id, reason: config.ok ? 'IDENTITY_REVIEW_REQUIRED' : config.code === 'PROFILE_REQUIRED' ? missingProfileReason(product) : config.code }; });
  // Separate existing draft/identity reviews from genuine missing registrations.
  for (const row of audit.registrations ?? []) {
    if (row.state === 'active') continue;
    const reason = row.state === 'draft' ? 'HQ_ALREADY_REGISTERED_DRAFT' : 'HQ_EXISTING_IDENTITY_REVIEW';
    if (!needsAttention.some(item => item.productId === row.productId && item.reason === reason)) needsAttention.push({ productId: row.productId, reason });
  }
  if (mode === 'inspect') return { mode, stagedCount: 0, examined: pending.length, rows: pending.slice(0, limit).map(row => ({ variantId: row.variantId, outcome: 'eligible' })), needsAttention, hasMore: pending.length > limit };
  const registeredById = new Map((audit.registrations ?? []).filter(row => row.state === 'active').map(row => [row.variantId, row]));
  if (registeredById.size) {
    const stale = await db.shopifyCatalogCandidate.findMany({
      where: { resolution: 'pending', shopifyVariantId: { in: [...registeredById.keys()] } },
      orderBy: { shopifyVariantId: 'asc' }, take: limit,
    });
    for (const candidate of stale) {
      try {
        const registered = registeredById.get(candidate.shopifyVariantId)!;
        const reused = await db.$transaction(tx => reconcileRegisteredCandidate(tx, candidate.id, registered),
          { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 20_000 });
        if (reused) rows.push({ variantId: candidate.shopifyVariantId, outcome: 'reused_active' });
      } catch {
        rows.push({ variantId: candidate.shopifyVariantId, outcome: 'needs_attention', reason: 'EXISTING_BINDING_REVIEW' });
      }
    }
  }
  // A missing profile must not make an unmatched website variant invisible to HQ operators.
  const stageable = audit.plan.unmatchedShopifyVariants.filter(row => row.productStatus === 'ACTIVE');
  if (!stageable.length) return { mode, stagedCount: 0, examined: rows.length, rows, needsAttention, hasMore: rows.length === limit };
  const runId = randomUUID();
  await db.statusAuditLog.create({ data: { entityType: 'catalog_auto_create', entityId: runId, newStatus: 'STARTED', actorType: 'system', metadataJson: JSON.stringify({ limit }) } });
  try {
    await db.$transaction(tx => deps.stage(tx, { plan: { ...audit.plan, unmatchedShopifyVariants: stageable }, fingerprint: audit.fingerprint, actorId: 'catalog-auto-create' }), { timeout: 60_000 });
  } catch {
    await db.statusAuditLog.create({ data: { entityType: 'catalog_auto_create', entityId: runId, newStatus: 'FAILED', actorType: 'system', metadataJson: JSON.stringify({ reason: 'STAGE_FAILED' }) } });
    throw new Error('CATALOG_STAGE_FAILED');
  }
  // Only pending candidates are retried. A completed/manual decision is never reopened here.
  const remainingLimit = Math.max(0, limit - rows.length);
  const candidates = pending.length && remainingLimit > 0 ? await db.shopifyCatalogCandidate.findMany({ where: { resolution: 'pending', shopifyVariantId: { in: pending.map(row => row.variantId) } }, orderBy: { shopifyVariantId: 'asc' }, take: remainingLimit }) : [];
  for (const candidate of candidates) {
    const product = safeProducts.find(row => row.id === candidate.shopifyProductId)!;
    const variant = product.variants.find(row => row.id === candidate.shopifyVariantId)!;
    const config = profiles.get(product.id)!;
    if (!config.ok) continue;
    const spec = config.profile.variants[canonicalShopifyVariantId(variant.id)]!;
    try {
      const outcome = await db.$transaction(async tx => {
        const current = await tx.shopifyCatalogCandidate.findUniqueOrThrow({ where: { id: candidate.id } });
        const claims = await tx.productPriceTier.findMany({ where: { OR: [
          { sku: { equals: variant.sku!, mode: 'insensitive' } },
          { shopifySku: { equals: variant.sku!, mode: 'insensitive' } },
          { shopifyVariantId: { in: [variant.id, canonicalShopifyVariantId(variant.id)] } },
        ] }, select: { id: true, productId: true, status: true, sku: true, shopifySku: true, shopifyVariantId: true, product: { select: { status: true } } } });
        const result = await deps.create(tx, {
          candidateId: current.id, expectedFingerprint: candidateResolutionFingerprint({ shopDomain: domain, candidate: current, claims }),
          shopDomain: domain, actorId: 'catalog-auto-create', category: config.profile.category, ...spec,
          source: { productId: product.id, variantId: variant.id, productTitle: product.title, variantTitle: variant.title, sku: variant.sku!, price: variant.price, shopifyStatus: product.status },
        });
        if (result.noop) return 'already_resolved';
        if (result.createdProduct && product.content) await tx.product.update({ where: { id: result.productId }, data: { description: product.content.description, imageUrl: product.content.imageUrl } });
        // Do not change historic drafts or partially created multi-variant parents.
        // Publication must be explicitly confirmed by Shopify, not inferred from ACTIVE.
        if (result.createdProduct && config.profile.autoActivate === true && product.variants.length === 1 &&
            product.publishedAt && Number.isFinite(Date.parse(product.publishedAt)) &&
            Date.parse(product.publishedAt) <= Date.now()) {
          const activated = await tx.product.updateMany({ where: { id: result.productId, status: 'draft' }, data: { status: 'active' } });
          if (activated.count !== 1) throw new Error('CATALOG_ACTIVATION_CONCURRENT');
          await tx.statusAuditLog.create({ data: {
            entityType: 'catalog_auto_activation', entityId: result.productId, previousStatus: 'draft', newStatus: 'active',
            actorType: 'system', actorId: 'catalog-auto-create',
            metadataJson: JSON.stringify({ shopifyProductId: product.id, shopifyVariantId: variant.id, tierId: result.tierId, runId }),
          } });
          return 'created_active';
        }
        return 'created_draft';
      }, { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 20_000 });
      rows.push({ variantId: variant.id, outcome });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'CREATE_FAILED';
      rows.push({ variantId: variant.id, outcome: 'needs_attention', reason: code });
    }
  }
  await db.statusAuditLog.create({ data: { entityType: 'catalog_auto_create', entityId: runId, newStatus: rows.some(row => row.outcome === 'needs_attention') ? 'PARTIAL' : 'FINISHED', actorType: 'system', metadataJson: JSON.stringify({ rows }) } });
  return { mode, stagedCount: stageable.length, examined: rows.length, rows, needsAttention, hasMore: rows.length === limit };
}
