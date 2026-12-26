import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { dispatchPreviewReceipt, inspectPreviewReceipt, previewReceiptOrder } from '@/lib/refill/preview-paid-receipt';

const receipt = 'cmy50rpji0002t6vu2kl1y69k';

async function authorized() {
  if (previewReceiptOrder() !== receipt) return false;
  const session = await getCurrentUser();
  if (!session?.userId || session.role !== 'admin') return false;
  const operator = await prisma.user.findUnique({where:{ id:session.userId },select:{role:true}});
  return operator?.role === 'admin';
}

async function once() {
  'use server';
  if (!await authorized()) return;
  const result = await dispatchPreviewReceipt(receipt);
  console.info('preview-y69k initial '+result);
  revalidatePath('/jar-exchange/flavours');
}

async function checkDuplicate() {
  'use server';
  if (!await authorized()) return;
  const state = await inspectPreviewReceipt();
  if (state?.state !== 'completed' || state.attempts !== 1) return;
  const result = await dispatchPreviewReceipt(receipt);
  console.info('preview-y69k duplicate '+result);
  revalidatePath('/jar-exchange/flavours');
}

export async function PreviewPaidNotice() {
  if (!await authorized()) return null;
  const state = await inspectPreviewReceipt();
  if (!state) return null;
  const done = state.state === 'completed' && state.attempts === 1;
  return <section className="space-y-2 rounded-xl border p-4">
    <h2 className="font-bold">獨立 Preview · LINE 付款與領取通知</h2>
    <p>furmosa-9903 · 好好寵物美容 · 菜菜雞首罐 NT$129 · y69k</p>
    <p>通知紀錄 {state.state} · 發送嘗試 {state.attempts ?? '無'} 次</p>
    {state.state === 'ready' && state.attempts === 0 && <form action={once}>
      <button type="submit" className="rounded-lg bg-navy px-4 py-2 text-white">用測試 Bot 發送一張 y69k 領取通知</button>
    </form>}
    {done && <form action={checkDuplicate}>
      <button type="submit" className="rounded-lg border px-4 py-2">驗證 y69k 重複通知攔截</button>
    </form>}
  </section>;
}
