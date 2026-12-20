import { merchantCommercialPeriodStatus } from '@/lib/merchants/commercial-module-input';
import { resolveCouponStoreForMerchant } from '@/lib/coupons/merchant-store-access';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { REFILL_INTRO_PRODUCTS } from '@/lib/jar-exchange/refill-plan-content';
import { REFILL_ACTIVE_STATUSES, REFILL_PAID_OPEN_STATUSES } from '@/lib/refill/constants';
import { RefillError } from '@/lib/refill/errors';
import { blockingRefillPayments } from '@/lib/refill/payment-state';

// Only a draft without a submitted payment ages out. A live or ambiguous
// trade continues to own one jar, irrespective of how long the gateway takes.
export const REFILL_DRAFT_WINDOW_MS = 60 * 60_000;

export function unavailableRefillStore() {
  return new RefillError(
    '原綁定店家目前無法提供換罐預購，請聯絡匠寵協助更換合作店家。',
    'STORE_NOT_READY',
    409,
  );
}

export async function requireRefillPreorderStore(
  merchantId: string,
  db: Prisma.TransactionClient = prisma,
) {
  const store = await resolveCouponStoreForMerchant(merchantId, db);
  if (!store) throw unavailableRefillStore();

  const periods = await db.merchantCommercialModule.findMany({
    where: { merchantId, mode: 'jar_exchange' },
    select: { effectiveFrom: true, effectiveUntil: true },
  });
  const now = new Date();
  // Existing stores without an explicit refill period still use their legacy configuration.
  if (periods.length && !periods.some((period) => merchantCommercialPeriodStatus(period, now) === 'active')) {
    throw unavailableRefillStore();
  }
  return store;
}

type Hold = {
  status: string;
  createdAt: Date;
  paidAt: Date | null;
  payments: { status: string; callbackPayload?: unknown }[];
};

export function holdsRefillStock(order: Hold, now: Date): boolean {
  if (order.status === 'completed') return false; // physical stock was debited
  if (order.status === 'payment_pending' ||
      REFILL_PAID_OPEN_STATUSES.some(status => status === order.status) ||
      blockingRefillPayments(order) > 0) return true;
  return order.status === 'draft' && order.payments.length === 0 &&
    order.createdAt.getTime() > now.getTime() - REFILL_DRAFT_WINDOW_MS;
}

// Holds are derived from orders, never a second write to physical stock.
// A failure, expiry or cancellation therefore cannot increment stock twice.
export async function refillHoldCounts(
  db: Prisma.TransactionClient, merchantId: string, flavourIds: string[], excludeId?: string,
) {
  const counts = new Map<string, number>();
  if (flavourIds.length === 0) return counts;
  const orders = await db.refillOrder.findMany({
    where: {
      merchantId, requestedFlavourId: { in: flavourIds },
      ...(excludeId ? { id: { not: excludeId } } : {}),
      status: { in: [...REFILL_ACTIVE_STATUSES, 'payment_failed'] },
    },
    select: {
      requestedFlavourId: true, status: true, createdAt: true, paidAt: true,
      payments: { select: { status: true, callbackPayload: true } },
    },
  });
  const now = new Date();
  for (const order of orders) {
    const id = order.requestedFlavourId;
    if (id && holdsRefillStock(order, now)) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export async function countRefillStockHolds(
  db: Prisma.TransactionClient, merchantId: string, flavourId: string, excludeId?: string,
) {
  return (await refillHoldCounts(db, merchantId, [flavourId], excludeId)).get(flavourId) ?? 0;
}

export async function assertRefillStockAvailable(
  tx: Prisma.TransactionClient, merchantId: string, flavourId: string | null, excludeId?: string,
) {
  const store = await requireRefillPreorderStore(merchantId, tx);
  const unavailable = () => new RefillError('這款目前缺貨，請改選有庫存的口味。', 'FLAVOUR_OUT_OF_STOCK', 409);
  if (!flavourId) throw unavailable();

  // The POS locks the very same stock row. Under READ COMMITTED, counting
  // in a second statement sees any reservation committed while we waited.
  const [stock] = await tx.$queryRaw<{ quantity: number; name: string }[]>`
    SELECT s.quantity, f.name
      FROM merchant_refill_stocks s
      JOIN stores st ON st.id = s.store_id
      JOIN refill_flavours f ON f.id = s.flavour_id
     WHERE st.slug = ${store.storeSlug} AND s.flavour_id = ${flavourId}
       AND s.is_available AND s.quantity > 0 AND f.is_active
       AND (f.available_from IS NULL OR f.available_from <= CURRENT_TIMESTAMP)
       AND (f.available_until IS NULL OR f.available_until >= CURRENT_TIMESTAMP)
     FOR UPDATE OF s`;
  if (!stock || !REFILL_INTRO_PRODUCTS.some(item => item.name === stock.name)) throw unavailable();
  const held = await countRefillStockHolds(tx, merchantId, flavourId, excludeId);
  if (stock.quantity <= held) throw unavailable();
}
