import type { Prisma } from '@prisma/client';
import { getCurrentUser } from '@/lib/auth';
import { resolveStockMovementReason } from '@/lib/merchant-stock-movement';
import { reserveStockTxnNumbers } from '@/lib/merchant-stock-txn-number';
import { merchantCommercialModesAt } from '@/lib/orders/merchant-commercial-access';
import { prisma } from '@/lib/prisma';
import { isIsolatedPreview } from '@/lib/refill/preview-payment-reconciliation';

// One fixed physical count. All identifiers are internal to this Preview batch.
const storeId = 'merchant_haohao';
const batch = 'RF1216-MER0029-COUNT';
const items = ['雞排', '柳葉魚', '丁香魚', '吻仔魚', '鴨肺', '豬耳朵'].map((name, i) => ({
  name, id: `${batch}-${i + 1}`,
}));
export const countNames = items.map(item => item.name).join('、');
const ids = items.map(item => item.id);

async function actorFor(merchantId: string) {
  // Shared gate checks the branch, both Preview flags, actual database and disabled external effects.
  if (merchantId !== storeId || !isIsolatedPreview() ||
      process.env.ECPAY_PREVIEW_STAGE_ENABLED === 'true' ||
      Date.now() >= Date.UTC(2026, 11, 21, 1, 15)) return null;
  const user = await getCurrentUser();
  return user?.role === 'admin' && user.userId ? user.userId : null;
}

async function inspect(tx: Prisma.TransactionClient, actorId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true } });
  if (actor?.role !== 'admin') return 'hidden';
  const store = await tx.merchant.findUnique({
    where: { id: storeId },
    select: {
      merchantId: true, name: true, status: true,
      commercialModules: { select: { mode: true, effectiveFrom: true, effectiveUntil: true } },
    },
  });
  if (!store || store.merchantId !== 'MER-0029' || store.name !== '好好寵物美容' || store.status !== 'active') {
    return 'hidden';
  }
  const modes = merchantCommercialModesAt(store.commercialModules, []);
  if (!modes.includes('consignment') || !modes.includes('jar_exchange')) return 'modules';

  const recorded = await tx.merchantStockTxn.count({
    where: { merchantId: storeId, id: { in: ids }, type: 'adjust', balanceAfter: 1, quantity: 1 },
  });
  if (recorded === items.length) return 'done';
  // Do not infer the flavour, weight or variant of a possible existing product.
  const names = [...items.map(item => item.name), '雞霸', '卵啵啵', '魩仔魚', '豬耳', '耳仔香', '耳條慢慢咬'];
  const candidates = await tx.product.findMany({
    where: { OR: [
      { id: { in: ids } }, { productId: { in: ids } }, { sku: { in: ids } },
      { sourceSku: { in: ['CK-05', 'FD-07', 'FD-09', 'DK-02', 'PK-02', 'PK-03'] } },
      ...names.map(name => ({ name: { contains: name } })),
    ] },
    select: { name: true, sku: true },
  });
  const conflict = candidates.some(p => p.name !== 'PR552-PDF-20261101 雞霸驗收' || p.sku !== 'FUR-0041');
  return recorded || conflict ? 'conflict' : 'ready';
}

export async function haohaoCountStatus(merchantId: string) {
  const actorId = await actorFor(merchantId);
  return actorId ? inspect(prisma, actorId) : 'hidden';
}

export async function confirmHaohaoCount(merchantId: string, form: FormData) {
  if (form.getAll('confirm').length !== 1 || form.get('confirm') !== 'count-six') return 'hidden';
  const actorId = await actorFor(merchantId);
  if (!actorId) return 'hidden';
  return prisma.$transaction(async tx => {
    const state = await inspect(tx, actorId);
    if (state !== 'ready') return state;
    const now = new Date();
    const reason = resolveStockMovementReason(1, 'count_correction');
    const numbers = await reserveStockTxnNumbers(tx, items.length, now);
    // Never upsert or overwrite stock. Only new, inactive product IDs qualify.
    // Product.price is required. Zero is a placeholder, never a retail offer.
    await tx.product.createMany({ data: items.map(({ name, id }) => ({
      id, productId: id, sku: id, name, productCategory: 'STANDARD', unit: '件',
      status: 'inactive', price: 0, reorderPoint: 0,
      consignmentEnabled: false, jarExchangeEnabled: false, wholesaleEnabled: false,
      notes: '好好寵物美容已送達寄賣盤點專用，尚未定價、未分規格，禁止收銀。',
    })) });
    await tx.merchantStock.createMany({ data: items.map(({ id }) => ({
      merchantId: storeId, productId: id, tierId: '', quantity: 1, lastCountAt: now,
    })) });
    await tx.merchantStockTxn.createMany({ data: items.map(({ name, id }, i) => ({
      id, txnNumber: numbers[i], merchantId: storeId, productId: id, tierId: '',
      type: reason.txnType, commercialMode: 'consignment', quantity: 1, balanceAfter: 1,
      unitPrice: 0, settlementQuantity: 0, commissionAmount: 0, companyRevenue: 0,
      note: `[${batch}] ${reason.value} 好好寵物美容已送達寄賣盤點，${name} 0 → 1 件，尚未定價。操作人 ${actorId}`,
    })) });
    return 'done';
  }, { isolationLevel: 'Serializable', maxWait: 10_000, timeout: 20_000 });
}
