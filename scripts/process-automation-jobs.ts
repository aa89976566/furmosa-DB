import { runChristmasSend } from '../lib/automation/christmas26-send';
import { prisma } from '../lib/prisma';
import { processDueAutomationJobs } from '../lib/automation/line-jobs';
import { retryFailedShopifyIntakes } from '../lib/shopify/recovery';
import { meetpetsAdapter } from '../lib/adoption/meetpets-source.mjs';
import { runAdoptionSync } from '../lib/adoption/sync-worker.mjs';
import { InventoryReconciliationRequiredError, runSalmonInventorySync } from '../lib/shopify/salmon-inventory-sync';
import { runExclusiveStockBatch } from '../lib/shopify/exclusive-stock-batch';
import { runCatalogAutoCreate } from '../lib/shopify/catalog-auto-create';
import { runScheduledCatalog } from '../lib/shopify/catalog-scheduled';

async function runExistingJobs() {
  const [automation, shopify] = await Promise.all([
    processDueAutomationJobs(50),
    retryFailedShopifyIntakes(prisma, 10),
  ]);
  console.log(JSON.stringify({ ok: true, automation, shopify }));
  if (process.env.SHOPIFY_INVENTORY_SYNC_ENABLED === 'true') {
    try {
      const mode = process.env.SHOPIFY_INVENTORY_SYNC_MODE === 'apply' ? 'apply' : 'inspect';
      console.log(JSON.stringify({ inventory: await runSalmonInventorySync(prisma, mode) }));
    } catch (error) {
      if (error instanceof InventoryReconciliationRequiredError) {
        console.warn('[shopify-inventory] Salmon inventory held for reconciliation; inspect shopify_inventory_sync audit');
      } else {
        console.error('[shopify-inventory] Blocked; inspect shopify_inventory_sync audit');
        process.exitCode = 1;
      }
    }
  }
  if (process.env.SHOPIFY_INVENTORY_SYNC_EXTENDED_ENABLED === 'true') {
    const mode = process.env.SHOPIFY_INVENTORY_SYNC_EXTENDED_MODE === 'apply' ? 'apply' : 'inspect';
    const inventoryBatch = await runExclusiveStockBatch(prisma, mode);
    console.log(JSON.stringify({ inventoryBatch }));
    if (inventoryBatch.reconciliationRequired) {
      console.warn('[shopify-inventory] Extended inventory held for reconciliation; inspect shopify_inventory_sync audit');
    }
    if (inventoryBatch.blocked > inventoryBatch.reconciliationRequired) process.exitCode = 1;
  }
  // Keep adoption source slowness/failures independent of existing order/LINE jobs.
  try {
    const adoption = await Promise.all([undefined, meetpetsAdapter].map(adapter => runAdoptionSync(prisma, {
      enabled: process.env.ADOPTION_SYNC_ENABLED === 'true',
      origin: 'scheduled', adapter,
    })));
    console.log(JSON.stringify({ adoption }));
  } catch (error) {
    console.error('[adoption-sync]', error instanceof Error ? error.message : 'Worker failed');
    process.exitCode = 1;
  }
}

async function main() {
  // Start on the cron tick even when an unrelated sync runs slowly. Never log LINE responses or tokens.
  const christmas = runChristmasSend(prisma).then(result => {
    if (result) console.log('[line-xmas26] ' + JSON.stringify(result));
  }).catch(() => { console.error('[line-xmas26] CHECK_FAILED'); });
  try {
    await runExistingJobs();
  } finally {
    await Promise.all([processCatalogSchedule(), christmas]);
  }
}

async function processCatalogSchedule() {
  // Existing cron service runs every five minutes; the catalog job claims at most one slot per UTC hour.
  // Run after existing jobs, with separate failure handling. Do not write inventory or orders.
  try {
    const catalogSchedule = await runScheduledCatalog(prisma, (mode, limit) => runCatalogAutoCreate(prisma, mode, limit));
    if (catalogSchedule.status !== 'disabled' && catalogSchedule.status !== 'already_run') {
      console.log(JSON.stringify({ catalogSchedule }));
    }
    if (catalogSchedule.status === 'failed' || catalogSchedule.status === 'partial') process.exitCode = 1;
  } catch {
    console.error('[shopify-catalog-schedule] CATALOG_SCHEDULE_FAILED');
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error('[automation-worker]', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
