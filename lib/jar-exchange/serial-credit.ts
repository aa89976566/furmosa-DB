import type { JarCode, Prisma } from '@prisma/client';
import { EXCLUDED_JAR_CODES } from '@/lib/jar-exchange/code-management';
import { resolveCustomerJarMerchantId } from '@/lib/jar-exchange/customer-store-attribution';
import { REFILL_PAID_OPEN_STATUSES } from '@/lib/refill/constants';

type Db = Prisma.TransactionClient;
type Decision = 'preorder' | 'counter' | 'credited' | 'review' | 'mismatch';

export async function readJarMember(db: Db, customerId: string) {
  const member = await db.customer.findUnique({
    where: { id: customerId },
    select: { storeId: true, signupStore: true, storeName: true },
  });
  if (!member) return null;
  // An old display name cannot substitute for a different or unresolved binding.
  const keys = [...new Set([member.storeId?.trim(), member.signupStore?.trim()].filter(Boolean))];
  const merchants = await Promise.all(keys.map(storeId => resolveCustomerJarMerchantId({ storeId }, db)));
  return {
    merchantId: merchants.length && merchants.every(id => id === merchants[0]) ? merchants[0] : null,
    hasBinding: keys.length > 0 || !!member.storeName?.trim(),
  };
}

async function hasHandlingHistory(db: Db, jar: JarCode) {
  const [history, delivery] = await Promise.all([
    db.statusAuditLog.findFirst({
      where: { entityType: 'jar_code', entityId: jar.id, newStatus: { in: ['used', 'issued', 'returned', 'expired'] } },
      select: { id: true },
    }),
    db.refillAuditLog.findFirst({ where: { success: true, serial: jar.code }, select: { id: true } }),
  ]);
  return Boolean(history || delivery);
}

/** Called under the same POS jar lock before any handoff or stock write. */
export async function canIssueForPickup(db: Db, jar: JarCode, merchantId: string) {
  const fresh = jar.status === 'unused' && !jar.issuedAt;
  const assignedToStore = jar.status === 'issued' && jar.issuedMerchantId === merchantId;
  if (!fresh && !assignedToStore) return false;
  if (EXCLUDED_JAR_CODES.some(code => code === jar.code) || jar.pointValue !== 1 ||
      jar.redeemedByCustomerId || jar.redeemedAt || jar.returnedAt || jar.returnedMerchantId ||
      jar.lockedByRefillOrderId || (jar.issuedMerchantId && jar.issuedMerchantId !== merchantId)) {
    return false;
  }
  const [previous, credit, history] = await Promise.all([
    db.refillOrder.findFirst({
      where: { OR: [{ newContainerSerial: jar.code }, { oldContainerSerial: jar.code }] }, select: { id: true },
    }),
    db.memberPointsLedger.findFirst({ where: { sourceType: 'jar_code_redeem', sourceRefId: jar.id }, select: { id: true } }),
    hasHandlingHistory(db, jar),
  ]);
  return !previous && !credit && !history;
}

/** Both entry points use the same evidence. For writes, call only after locking the jar. */
export async function inspectJarCredit(
  db: Db, jar: JarCode, customerId: string, merchantId: string,
  scope?: { refillOrderId: string },
): Promise<Decision> {
  // Do not filter by owner, status or receipt here. A mismatch must never turn
  // a preorder into a counter sale. Older data has no unique serial on orders.
  const orders = await db.refillOrder.findMany({
    where: { newContainerSerial: jar.code },
    select: {
      id: true, customerId: true, merchantId: true, status: true, paidAt: true, completedAt: true,
      newContainerSerial: true, oldContainerSerial: true, deliveredQuantity: true, pointsAwardedAt: true,
    },
    take: 2,
  });
  const order = orders[0];
  if (orders.length > 1 || EXCLUDED_JAR_CODES.some(code => code === jar.code)) return 'review';
  if (scope && (!order || order.id !== scope.refillOrderId)) return 'mismatch';
  if (jar.issuedMerchantId && jar.issuedMerchantId !== merchantId) return 'mismatch';
  if (jar.redeemedByCustomerId && jar.redeemedByCustomerId !== customerId) return 'mismatch';
  if (jar.returnedMerchantId && jar.returnedMerchantId !== merchantId) return 'mismatch';
  if (order) {
    if (order.customerId !== customerId || order.merchantId !== merchantId) return 'mismatch';
    if (order.status !== 'completed' || !order.paidAt || !order.completedAt ||
        (order.deliveredQuantity != null && order.deliveredQuantity !== 1) ||
        order.newContainerSerial !== jar.code || order.oldContainerSerial === jar.code ||
        !jar.issuedAt || jar.issuedMerchantId !== merchantId || jar.redeemedByCustomerId !== customerId ||
        jar.pointValue !== 1 || !['issued', 'used'].includes(jar.status)) return 'review';
  } else if (jar.status !== 'unused' && jar.status !== 'used') {
    // An issued jar without a verifiable handoff needs review.
    return 'review';
  }

  // Prior versions sometimes credited at handoff, before jar_code_redeem.
  // Check both sources and all owners, while exposing only the caller's own credit.
  const credits = await db.memberPointsLedger.findMany({
    where: { OR: [
      { sourceType: 'jar_code_redeem', sourceRefId: jar.id },
      ...(order ? [{ sourceType: 'refill_completed', sourceRefId: order.id }] : []),
    ] },
    select: { customerId: true, pointsChange: true },
    take: 2,
  });
  if (credits.length) {
    return credits.length === 1 && credits[0].customerId === customerId &&
      credits[0].pointsChange === 1 && jar.pointValue === 1 && jar.redeemedByCustomerId === customerId &&
      ((jar.status === 'used' && jar.returnedMerchantId === merchantId) || (jar.status === 'issued' && !!order))
      ? 'credited' : 'review';
  }
  if (order?.pointsAwardedAt || jar.status === 'used' || jar.returnedAt || jar.returnedMerchantId ||
      jar.redeemedAt) return 'review';
  if (order) {
    if (jar.lockedByRefillOrderId) {
      // The next exchange can reserve this jar before its original credit.
      // Do not clear the reservation, and never credit a physically returned jar.
      const next = await db.refillOrder.findUnique({
        where: { id: jar.lockedByRefillOrderId },
        select: { customerId: true, merchantId: true, oldContainerSerial: true, oldContainerReturnedAt: true, status: true },
      });
      if (!next || next.oldContainerSerial !== jar.code || next.customerId !== customerId ||
          next.merchantId !== merchantId || next.oldContainerReturnedAt ||
          !['draft', 'payment_pending', 'payment_failed', 'paid_waiting_return'].includes(next.status)) return 'review';
    }
    return 'preorder';
  }

  // Counter codes and not-yet-assigned stock share the unused pool. Never
  // infer a counter sale from an unlinked code during a pending pickup.
  if (jar.issuedAt || jar.lockedByRefillOrderId || jar.redeemedByCustomerId || jar.pointValue < 1) return 'review';
  const [reservation, history] = await Promise.all([
    db.refillOrder.findFirst({
      where: { OR: [
        { oldContainerSerial: jar.code },
        { customerId, status: { in: [...REFILL_PAID_OPEN_STATUSES, 'payment_pending'] } },
      ] }, select: { id: true },
    }),
    hasHandlingHistory(db, jar),
  ]);
  return reservation || history ? 'review' : 'counter';
}
