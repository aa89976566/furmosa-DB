import { prisma } from '@/lib/prisma';

export async function findCustomerByLineUserId(lineUserId: string) {
  const uid = lineUserId.trim();
  if (!uid) return null;
  const rows = await prisma.customer.findMany({
    where: { lineUserId: uid },
    take: 2,
    select: {
      id: true,
      name: true,
      customerId: true,
      lineDisplay: true,
      signupStore: true,
      storeId: true,
      storeName: true,
      petName: true,
    },
  });
  // 不把衝突當成新訪客，避免下游重複開戶。
  if (rows.length > 1) throw new Error('會員關聯待確認，請聯絡客服');
  return rows[0] ?? null;
}
