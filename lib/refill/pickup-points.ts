import { inspectJarHandoffs, readJarHandoffs, readJarMember } from '@/lib/jar-exchange/serial-credit';
import { prisma } from '@/lib/prisma';

// Keep the receipt entry point confined to the independent test LIFF.
export function pickupEntryEnabled() {
  return process.env.APP_ENV?.trim() === 'preview' && process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216' &&
    process.env.LINE_LIFF_ID_REFILL?.trim() === '2011004252-lFGArUGj';
}

type Pickup = {
  id: string; status: string; paidAt: string | Date | null; merchantId: string; newContainerSerial: string | null;
};

export async function pickupPointStatus(order: Pickup, customerId: string) {
  if (!pickupEntryEnabled() || order.status !== 'completed') return undefined;
  return readPickupCredit(order, customerId, true);
}

// Server-side only. Delivery notifications can be queued before the customer
// has entered their serial. Check this exact handoff again at delivery time.
export async function readPickupCredit(order: Pickup, customerId: string, prefetchHandoffs = false) {
  if (order.status !== 'completed' || !order.paidAt || !order.newContainerSerial) return 'review';
  // The Preview receipt already has the authenticated order's serial. Read
  // all matching handoffs alongside the jar, before checking the live ledger.
  const [jar, member, handoffs] = await Promise.all([
    prisma.jarCode.findUnique({ where: { code: order.newContainerSerial } }),
    readJarMember(prisma, customerId),
    prefetchHandoffs ? readJarHandoffs(prisma, order.newContainerSerial) : undefined,
  ]);
  if (!jar || !member?.merchantId || member.merchantId !== order.merchantId) return 'review';
  const status = await inspectJarHandoffs(prisma, jar, customerId, member.merchantId,
    handoffs ?? await readJarHandoffs(prisma, jar.code), { refillOrderId: order.id });
  return status === 'credited' ? 'credited' : status === 'preorder' ? 'available' : 'review';
}
