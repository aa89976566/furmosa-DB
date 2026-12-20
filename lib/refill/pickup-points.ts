import { inspectJarCredit, readJarMember } from '@/lib/jar-exchange/serial-credit';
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
  return readPickupCredit(order, customerId);
}

// Server-side only. Delivery notifications can be queued before the customer
// has entered their serial. Check this exact handoff again at delivery time.
export async function readPickupCredit(order: Pickup, customerId: string) {
  if (order.status !== 'completed' || !order.paidAt || !order.newContainerSerial) return 'review';
  const [jar, member] = await Promise.all([
    prisma.jarCode.findUnique({ where: { code: order.newContainerSerial } }),
    readJarMember(prisma, customerId),
  ]);
  if (!jar || !member?.merchantId || member.merchantId !== order.merchantId) return 'review';
  const status = await inspectJarCredit(prisma, jar, customerId, member.merchantId, { refillOrderId: order.id });
  return status === 'credited' ? 'credited' : status === 'preorder' ? 'available' : 'review';
}
