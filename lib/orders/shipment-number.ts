import type { Prisma } from '@prisma/client';

export async function nextShipmentNumber(tx: Prisma.TransactionClient) {
  const d = new Date();
  const prefix = `SHP-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}-`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shipment-number-v2:${prefix}`}))`;
  const last = await tx.shipment.findFirst({
    where: { shipmentNumber: { startsWith: prefix } },
    orderBy: { shipmentNumber: 'desc' },
    select: { shipmentNumber: true },
  });
  const seq = last ? Number(last.shipmentNumber.slice(prefix.length)) + 1 : 1;
  return `${prefix}${String(seq).padStart(4, '0')}`;
}
