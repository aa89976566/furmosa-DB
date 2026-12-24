import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { fetchShopifyCatalog } from './catalog-source';
import { planShopifyHqCatalogSync, type CatalogSyncPlan } from './catalog-sync';
import { getShopifyAdminAccessToken, shopifyAdminAuthConfigFromEnv } from './admin-access-token';
import { checkListingRules } from './listing-rules';
import { existingCatalogRegistrations } from './catalog-registration';

export function catalogSyncFingerprint(plan: CatalogSyncPlan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

export async function loadShopifyCatalogAudit(db: Pick<PrismaClient, 'product'>) {
  const auth = shopifyAdminAuthConfigFromEnv();
  const token = await getShopifyAdminAccessToken(auth);
  const [allShopifyProducts, allHqProducts] = await Promise.all([
    fetchShopifyCatalog({ domain: auth.domain, token }),
    db.product.findMany({
      // The storefront audit is an action queue for products HQ still intends to sell.
      // Draft/inactive products keep their historical tiers, but must not block the
      // active-catalog reconciliation after an operator has deliberately retired them.
      where: { OR: [
        { productCategory: 'STANDARD', status: 'active' },
        { priceTiers: { some: { shopifyVariantId: { not: null } } } },
      ] },
      orderBy: [{ productId: 'asc' }, { id: 'asc' }],
      select: {
        id: true, productId: true, name: true, status: true, productCategory: true, price: true, sourceSku: true, description: true, imageUrl: true,
        priceTiers: {
          orderBy: [{ weightGrams: 'asc' }, { unitQty: 'asc' }, { id: 'asc' }],
          select: {
            id: true, status: true, sku: true, shopifySku: true, shopifyVariantId: true,
            weightGrams: true, unit: true, unitQty: true, price: true,
          },
        },
      },
    }),
  ]);
  const shopifyProducts = allShopifyProducts.filter((product) => product.status === 'ACTIVE');
  const hqProducts = allHqProducts.filter(product => product.productCategory === 'STANDARD' && product.status === 'active');
  const plan = planShopifyHqCatalogSync(shopifyProducts, hqProducts);
  const registrations = existingCatalogRegistrations(shopifyProducts, allHqProducts);
  const registeredIds = new Set(registrations.map(row => row.variantId));
  // The sync plan itself retains standard active-only mutation rules. Registration
  // coverage must consider every existing exact claim before offering creation.
  plan.unmatchedShopifyVariants = plan.unmatchedShopifyVariants.filter(row => !registeredIds.has(row.variantId));
  for (const row of registrations) if (row.state !== 'active') plan.conflicts.push({
    code: row.state === 'draft' ? 'HQ_ALREADY_REGISTERED_DRAFT' : 'HQ_EXISTING_IDENTITY_REVIEW',
    message: row.state === 'draft' ? 'HQ 已有草稿規格，應沿用既有主檔而非重新建立' : 'HQ 已有規格身分但狀態或 SKU 需核對，不重新建立',
    ids: [row.productId, row.variantId],
  });
  const listingChecks = shopifyProducts.map(product => ({ productId: product.id, title: product.title, ...checkListingRules(product, shopifyProducts) }));
  return { shopifyProducts, hqProducts, plan, listingChecks, registrations, fingerprint: catalogSyncFingerprint(plan) };
}

type CatalogSyncTx = Pick<Prisma.TransactionClient, 'productPriceTier' | 'product' | 'statusAuditLog'>;

export async function applyCatalogSyncPlan(tx: CatalogSyncTx, input: {
  plan: CatalogSyncPlan;
  fingerprint: string;
  actorId: string;
}) {
  const changeCount = input.plan.tierUpdates.length + input.plan.productUpdates.length + input.plan.tierArchives.length;
  if (changeCount > 500) throw new Error(`本次變更 ${changeCount} 筆，超過安全上限 500；已停止套用`);
  for (const row of input.plan.tierUpdates) {
    await tx.productPriceTier.update({
      where: { id: row.tierId },
      // HQ owns prices. Ignore prices even in previously generated plans.
      data: { sku: row.sku, shopifySku: row.shopifySku, shopifyVariantId: row.shopifyVariantId, status: row.status },
    });
  }
  for (const row of input.plan.tierArchives) {
    await tx.productPriceTier.update({ where: { id: row.tierId }, data: { status: 'archived' } });
  }
  for (const row of input.plan.productUpdates) {
    await tx.product.update({ where: { id: row.productId }, data: { name: row.name, status: row.status,
      ...(row.description !== undefined ? { description: row.description } : {}),
      ...(row.imageUrl !== undefined ? { imageUrl: row.imageUrl } : {}),
    } });
  }
  const runId = randomUUID();
  await tx.statusAuditLog.create({
    data: {
      entityType: 'shopify_hq_catalog_sync', entityId: runId, newStatus: 'APPLIED',
      actorType: 'user', actorId: input.actorId,
      metadataJson: JSON.stringify({
        fingerprint: input.fingerprint,
        changes: { total: changeCount, tierUpdates: input.plan.tierUpdates.length, productUpdates: input.plan.productUpdates.length, tierArchives: input.plan.tierArchives.length },
        remaining: { conflicts: input.plan.conflicts.length, unmatchedShopifyVariants: input.plan.unmatchedShopifyVariants.length, blankShopifyVariants: input.plan.blankShopifyVariants.length, unmatchedHqTiers: input.plan.unmatchedHqTiers.length },
      }),
    },
  });
  return { runId, changeCount };
}

type CatalogCandidateTx = Pick<Prisma.TransactionClient, 'shopifyCatalogCandidate' | 'statusAuditLog'>;

export const SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX = '[system:stale_candidate]';
export const SHOPIFY_CANDIDATE_NO_SKU_NOTE = 'Shopify 規格不需 SKU；不建立 HQ 庫存商品';

function restoredCandidateNote(note: string | null) {
  if (note === SHOPIFY_CANDIDATE_NO_SKU_NOTE) return null;
  if (!note?.startsWith(SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX)) return note;
  const restored = note.slice(SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX.length).replace(/^\n/, '');
  return restored || null;
}

export async function stageUnmatchedCatalog(tx: CatalogCandidateTx, input: {
  plan: CatalogSyncPlan;
  fingerprint: string;
  actorId: string;
}) {
  const rows = input.plan.unmatchedShopifyVariants
    .map((row) => ({ ...row, sku: row.sku }))
    .sort((left, right) => left.variantId.localeCompare(right.variantId));
  if (rows.length > 500) throw new Error(`本次待建商品 ${rows.length} 筆，超過安全上限 500；已停止登記`);

  for (const row of rows) {
    await tx.shopifyCatalogCandidate.upsert({
      where: { shopifyVariantId: row.variantId },
      create: {
        shopifyProductId: row.productId,
        shopifyVariantId: row.variantId,
        productTitle: row.productTitle,
        variantTitle: row.variantTitle,
        sku: row.sku,
        price: row.price,
        shopifyStatus: row.productStatus,
      },
      update: {
        productTitle: row.productTitle,
        variantTitle: row.variantTitle,
        sku: row.sku,
        price: row.price,
        shopifyStatus: row.productStatus,
        lastSeenAt: new Date(),
      },
    });
  }

  const rowIds = rows.map((row) => row.variantId);
  let reopenedCount = 0;
  if (rowIds.length > 0) {
    const reopenable = await tx.shopifyCatalogCandidate.findMany({
      where: {
        shopifyVariantId: { in: rowIds },
        resolution: 'unavailable',
        OR: [
          { notes: SHOPIFY_CANDIDATE_NO_SKU_NOTE },
          { notes: { startsWith: SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX } },
        ],
      },
      select: { id: true, notes: true },
    });
    for (const candidate of reopenable) {
      const result = await tx.shopifyCatalogCandidate.updateMany({
        where: { id: candidate.id, resolution: 'unavailable' },
        data: {
          resolution: 'pending',
          notes: restoredCandidateNote(candidate.notes),
          resolvedAt: null,
          resolvedById: null,
        },
      });
      reopenedCount += result.count;
    }
  }

  let closedCount = 0;
  if (rowIds.length > 0) {
    const currentVariantIds = [
      ...rowIds,
      ...input.plan.blankShopifyVariants.map((row) => row.variantId),
    ];
    const stale = await tx.shopifyCatalogCandidate.findMany({
      where: {
        resolution: 'pending',
        shopifyVariantId: { notIn: currentVariantIds },
      },
      select: { id: true, notes: true },
    });
    const resolvedAt = new Date();
    for (const candidate of stale) {
      const result = await tx.shopifyCatalogCandidate.updateMany({
        where: { id: candidate.id, resolution: 'pending' },
        data: {
          resolution: 'unavailable',
          notes: candidate.notes
            ? `${SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX}\n${candidate.notes}`
            : SHOPIFY_CANDIDATE_STALE_NOTE_PREFIX,
          resolvedAt,
          resolvedById: null,
        },
      });
      closedCount += result.count;
    }
  }

  // Active Shopify bundle/special variants may intentionally omit SKU. They are
  // visible in the audit for reference, but are not HQ product-creation work.
  if (input.plan.blankShopifyVariants.length > 0) {
    await tx.shopifyCatalogCandidate.updateMany({
      where: {
        shopifyVariantId: { in: input.plan.blankShopifyVariants.map((row) => row.variantId) },
        resolution: 'pending',
      },
      data: {
        resolution: 'unavailable',
        notes: SHOPIFY_CANDIDATE_NO_SKU_NOTE,
        resolvedAt: new Date(),
        resolvedById: null,
      },
    });
  }

  const runId = randomUUID();
  await tx.statusAuditLog.create({
    data: {
      entityType: 'shopify_catalog_candidate_import', entityId: runId, newStatus: 'IMPORTED',
      actorType: 'user', actorId: input.actorId,
      metadataJson: JSON.stringify({
        fingerprint: input.fingerprint,
        candidateCount: rows.length,
        ignoredBlankSkuCount: input.plan.blankShopifyVariants.length,
        closedCount,
        reopenedCount,
      }),
    },
  });
  return { runId, candidateCount: rows.length, closedCount, reopenedCount };
}
