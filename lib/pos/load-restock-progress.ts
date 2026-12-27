import { prisma } from '@/lib/prisma';

/** Shared read-only query; callers must authorize the selected merchant first. */
export function loadMerchantRestockProgress(merchantId: string) {
  return prisma.restockRequest.findMany({
    where: { merchantId },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      requestType: true,
      status: true,
      createdAt: true,
      expectedArrivalDate: true,
      shipment: { select: { status: true, updatedAt: true } },
    },
  });
}
