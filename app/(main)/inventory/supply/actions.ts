'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { supplyNotes, supplyMode, supplyLinks, supplyHint } from '@/lib/inventory/supply';

export async function saveSupply(id: string, version: string, mode: string, link: string, hint: string, channel: string) {
  if (![id, version, mode, link, hint, channel].every(value => typeof value === 'string')) return '請確認輸入資料';
  const session = await getCurrentUser();
  if (!session?.userId) return '請重新登入 HQ';
  const result = await prisma.$transaction(async tx => {
    const actor = await tx.user.findFirst({
      where: { id: session.userId, role: { in: ['admin', 'warehouse'] } }, select: { id: true },
    });
    if (!actor) return '需要管理員或倉管權限';
    const where = { id, productCategory: 'STANDARD', status: { in: ['active', 'draft'] } };
    const product = await tx.product.findFirst({ where, select: { sku: true, notes: true, updatedAt: true } });
    const retry = '商品已變更，請重新整理後再核對';
    if (!product || product.updatedAt.toISOString() !== version) return retry;
    let notes: string;
    try {
      notes = supplyNotes(product.sku, product.notes, mode, link, hint, channel);
    } catch (error) {
      return error instanceof Error ? error.message : '請確認供貨方式與網址';
    }
    const updated = await tx.product.updateMany({ where: { ...where, updatedAt: product.updatedAt }, data: { notes } });
    if (updated.count !== 1) return retry;
    // Return only the public fields for this card, never raw notes or vendor data.
    const saved = await tx.product.findUniqueOrThrow({
      where: { id },
      select: { sku: true, notes: true, updatedAt: true, vendor: { select: { status: true, name: true, notes: true } } },
    });
    if (saved.notes !== notes) throw new Error('貨源設定與儲存結果不符');
    const vendor = saved.vendor?.status === 'active' ? saved.vendor : null;
    return {
      version: saved.updatedAt.toISOString(),
      mode: supplyMode(saved.sku, saved.notes),
      links: supplyLinks(saved.notes, vendor?.notes, vendor?.name),
      hint: supplyHint(saved.notes),
    };
  });
  if (typeof result !== 'string') {
    for (const path of ['/inventory/supply', '/inventory', '/dashboard', '/products/health', '/products/' + id, '/shipments']) {
      revalidatePath(path);
    }
  }
  return result;
}
