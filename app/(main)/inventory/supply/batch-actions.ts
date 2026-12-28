'use server';

import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { VendorBatchError, type BatchResult } from '@/lib/inventory/vendor-batches';
import { saveVendorBatch } from '@/lib/inventory/vendor-batch-store';

async function submit(data: FormData, kind: 'order' | 'delivery'): Promise<BatchResult> {
  const session = await getCurrentUser();
  if (!session?.userId) return { error: '請重新登入 HQ' };
  try {
    const batch = await saveVendorBatch(prisma, session.userId, data, kind);
    for (const path of ['/inventory/supply', '/dashboard']) {
      try { revalidatePath(path); } catch { console.error('[inventory] BATCH_REFRESH_FAILED_AFTER_COMMIT'); }
    }
    return { batch };
  } catch (error) {
    if (error instanceof VendorBatchError) return { error: error.message };
    const code = (error as { code?: string } | null)?.code;
    if (code === 'P2002') return { error: kind === 'order' ? '這家廠商已有相同批號，請核對原批次' : '這家廠商已有相同單號，請核對原紀錄' };
    if (code === 'P2034') return { error: '其他人正在更新這一批，請重新整理後再核對' };
    return { error: '無法確認儲存結果，請重新整理核對，勿重複登記' };
  }
}

export async function registerVendorBatch(data: FormData): Promise<BatchResult> {
  return submit(data, 'order');
}

export async function recordVendorDelivery(data: FormData): Promise<BatchResult> {
  return submit(data, 'delivery');
}
