import type { Prisma } from '@prisma/client';

// Recheck the verified subject inside the same serializable transaction as the write.
export async function currentOwnerWhere(
  tx: Prisma.TransactionClient, id: string, lineUserId: string,
) {
  if (!id || !lineUserId.trim() || lineUserId !== lineUserId.trim()) return null;
  const owners = await tx.customer.findMany({
    where: { lineUserId }, select: { id: true }, take: 2,
  });
  if (owners.length !== 1 || owners[0].id !== id) return null;
  return { id, lineUserId };
}
