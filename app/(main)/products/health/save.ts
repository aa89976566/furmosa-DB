'use server';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { healthEdit } from '@/lib/products/health-edit';

export async function saveHealth(form: FormData) {
  const actor = await getCurrentUser();
  if (!actor || !['admin', 'warehouse'].includes(actor.role)) return '請由商品管理人員更新。';
  const id = String(form.get('id') ?? '');
  const current = await prisma.product.findUnique({
    where: { id },
    select: {
      updatedAt: true,
      notes: true,
      productCategory: true,
      _count: { select: { priceTiers: true } },
    },
  });
  if (!current || current.updatedAt.toISOString() !== form.get('version'))
    return '商品已更新，請重新載入。';
  let data;
  try {
    data = healthEdit(
      form,
      current.notes,
      current.productCategory === 'STANDARD' && !current._count.priceTiers,
    );
  } catch (error) {
    return error instanceof Error ? error.message : '請確認欄位';
  }
  if (!Object.keys(data).length) return '請填寫要更新的欄位。';
  const result = await prisma.product.updateMany({
    where: {
      id,
      updatedAt: current.updatedAt,
      ...(data.price || data.cost ? { priceTiers: { none: {} } } : {}),
    },
    data,
  });
  if (!result.count) return '商品已異動，請重新載入。';
  revalidatePath('/products');
  revalidatePath('/products/' + id);
  revalidatePath('/products/health');
  revalidatePath('/vendors');
  revalidatePath('/inventory/supply');
  return null;
}
