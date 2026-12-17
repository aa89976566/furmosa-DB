import { hasJarCredit } from '@/lib/jar-exchange/redeem-code';
import { prisma } from '@/lib/prisma';

// Keep the receipt entry point confined to the independent test LIFF.
export function pickupEntryEnabled() {
  return process.env.APP_ENV?.trim() === 'preview' && process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216' &&
    process.env.LINE_LIFF_ID_REFILL?.trim() === '2011004252-lFGArUGj';
}

export async function pickupPointStatus(
  order: { status: string; paidAt: string | null; merchantId: string; newContainerSerial: string | null },
  customerId: string,
) {
  if (!pickupEntryEnabled() || order.status !== 'completed') return undefined;
  if (!order.paidAt || !order.newContainerSerial) return 'review';
  const jar = await prisma.jarCode.findUnique({
    where: { code: order.newContainerSerial },
    select: { id: true, issuedMerchantId: true, redeemedByCustomerId: true, status: true, pointValue: true },
  });
  if (!jar || jar.issuedMerchantId !== order.merchantId || jar.redeemedByCustomerId !== customerId ||
      jar.pointValue !== 1) return 'review';
  if (await hasJarCredit(prisma, customerId, jar.id)) return 'credited';
  return jar.status === 'issued' ? 'available' : 'review';
}
