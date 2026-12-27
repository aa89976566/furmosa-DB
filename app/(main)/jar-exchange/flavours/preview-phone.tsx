import { previewReceiptOrder, inspectPreviewReceipt, testBotReady } from '@/lib/refill/preview-paid-receipt';
import { isEcpayCheckoutAllowed } from '@/lib/payments/ecpay/config';
import { revalidatePath } from 'next/cache';
import { getCurrentUser } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { phoneTrial, trialConflict, trialKey } from '@/lib/refill/preview-card';
import { createRefillOrder } from '@/lib/refill/service';

// No order, customer, price, or operator is taken from the browser. The
// admin action creates a draft only. Payment always requires a LINE owner.
async function phoneContext() {
  const trial = phoneTrial();
  if (!trial) return null;
  const session = await getCurrentUser();
  if (!session?.userId || session.role !== 'admin') return null;
  const admin = await prisma.user.findUnique({ where: { id: session.userId }, select: { role: true } });
  if (admin?.role !== 'admin') return null;
  const anchor = await prisma.refillOrder.findUnique({
    where: {
      id: trial.prior, status: 'paid_waiting_return', customer: { customerId: 'furmosa-9903', lineUserId: { not: null } },
      merchant: { merchantId: 'MER-0029', name: '好好寵物美容' }, requestedFlavour: { name: '菜菜雞' },
      orderType: 'first', totalAmount: 129,
    },
    select: { customerId: true, requestedFlavourId: true, merchantId: true },
  });
  if (!anchor?.requestedFlavourId) return null;
  const draft = await prisma.refillOrder.findUnique({
    where: { idempotencyKey: trialKey(anchor.customerId, trial.prior) },
    select: {
      id: true, status: true, totalAmount: true, merchantId: true, requestedFlavourId: true, customerId: true,
      orderType: true, paidAt: true, _count: { select: { payments: true } },
    },
  });
  if (draft && (draft.customerId !== anchor.customerId || draft.merchantId !== anchor.merchantId ||
      draft.requestedFlavourId !== anchor.requestedFlavourId || draft.orderType !== 'first' ||
      draft.totalAmount !== 129 || draft.id === trial.prior || draft.id === trial.lookup || draft.id === trial.base)) return null;
  return { draft, input: { previewAdminId: session.userId, customerId: anchor.customerId,
    requestedFlavourId: anchor.requestedFlavourId, previewPriorOrderId: trial.prior, requestedOrderType: 'first' as const } };
}

export async function prepareDraft() {
  'use server';
  const context = await phoneContext();
  if (!context) throw trialConflict();
  if (!context.draft) await createRefillOrder(context.input);
  revalidatePath('/jar-exchange/flavours');
}

export async function PreviewPhoneDraft() {
  const context = await phoneContext();
  if (!context) return null;
  const draft = context.draft;
  const exact = draft && draft.id === previewReceiptOrder();
  const notice = exact ? await inspectPreviewReceipt() : null;
  const bot = exact && await testBotReady(draft.id);
  return <section className="space-y-2 rounded-xl border p-4">
    <h2 className="font-bold">獨立 Preview · 手機付款測試</h2>
    <p>furmosa-9903 · 好好寵物美容 · 菜菜雞首罐 NT$129</p>
    <p>測試用 1 罐，實體盤點不變。此處不會送出付款。</p>
    {draft ? <>
      <p>本次預購編號 {draft.id}</p>
      <p>測試付款開關 {isEcpayCheckoutAllowed() ? '已開啟' : '關閉'}</p>
      <p>通知設定 {bot ? '已核對測試 Bot' : '尚未就緒'}</p>
      <p>通知狀態 {notice?.state === 'wrong-job' && draft.status === 'draft' ? '等待付款' : notice?.state ?? '未啟用'} · 發送嘗試 {notice?.attempts ?? 0} 次</p>
      <p>{draft.status === 'draft' && !draft.paidAt && draft._count.payments === 0
        ? '新單已建立，尚未送出付款' : '此單已進入後續流程，請勿重刷'}</p>
    </> : <form action={prepareDraft}>
      <button type="submit" className="rounded-lg bg-navy px-4 py-2 text-white">建立一筆 NT$129 測試草稿</button>
    </form>}
  </section>;
}
