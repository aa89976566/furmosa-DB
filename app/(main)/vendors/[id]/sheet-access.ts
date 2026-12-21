import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export async function vendorSheetAccess() {
  const session = await getCurrentUser();
  const user = session?.userId && await prisma.user.findUnique({
    where: { id: session.userId }, select: { role: true },
  });
  const role = user ? user.role : null;
  const edit = role === 'admin' || role === 'warehouse';
  return { edit, view: edit || role === 'inventory_reviewer' };
}
