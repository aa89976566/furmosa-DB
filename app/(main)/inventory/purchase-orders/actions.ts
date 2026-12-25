'use server';
import { createHash } from 'node:crypto';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { refreshInventoryViews } from '@/lib/inventory/refresh-views';
import { getCurrentUser } from '@/lib/auth';
import { parseMoneyToCents } from '@/lib/inventory/purchase-cost';
import { loadVendorBatchOrder } from '@/lib/inventory/vendor-batch-order';
import { createPurchaseOrder, receivePurchaseOrder } from '@/lib/inventory/purchase-orders';

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;

function signatureOk(type: string, data: Buffer) {
  if (type === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (type === 'image/png') return data.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (type === 'image/webp') return data.subarray(0,4).toString() === 'RIFF' && data.subarray(8,12).toString() === 'WEBP';
  return type === 'application/pdf' && data.subarray(0,5).toString() === '%PDF-';
}

function safeError(error: unknown, fallback: string) {
  const raw = error instanceof Error ? error.message : '';
  return raw && raw.length <= 180 && !raw.includes('Invalid `prisma') && !raw.includes('DATABASE_URL') ? raw : fallback;
}

async function requireInventoryUser() {
  const user = await getCurrentUser();
  if (!user || !['admin','warehouse','finance'].includes(user.role)) throw new Error('你沒有採購入庫權限');
  return user;
}

export async function createPendingPurchaseOrder(formData: FormData) {
  const result = await submitPurchaseOrder(formData);
  if (result.ok) redirect('/inventory/purchase-orders/' + encodeURIComponent(result.orderId) + '?created=1');
  redirect('/inventory/purchase-orders/new?' + new URLSearchParams({ error: result.error }));
}

export async function createBatchPurchaseOrder(vendorId: string, batchId: string, formData: FormData) {
  const result = await submitBatchPurchaseOrder(vendorId, batchId, formData);
  if (result.ok) redirect('/inventory/purchase-orders/' + encodeURIComponent(result.orderId) + '?created=1');
  redirect('/inventory/purchase-orders/new?' + new URLSearchParams({ error: result.error, vendor: vendorId, batch: batchId }));
}

export async function submitBatchPurchaseOrder(vendorId: string, batchId: string, formData: FormData) {
  return submitPurchaseOrder(formData, { vendorId, batchId });
}

async function submitPurchaseOrder(formData: FormData, source?: { vendorId: string; batchId: string }) {
  try {
    const user = await requireInventoryUser();
    const productIds = formData.getAll('productId').map(String);
    const quantities = formData.getAll('quantityGrams').map(String);
    const amounts = formData.getAll('rawAmount').map(String);
    const items = productIds.map((productId, index) => ({ productId: productId.trim(), index })).filter((x) => x.productId).map(({ productId, index }) => ({
      productId,
      quantityGrams: Number(quantities[index]),
      rawAmountCents: parseMoneyToCents(amounts[index] ?? '', '品項金額'),
    }));
    const files = formData.getAll('attachments').filter((x): x is File => x instanceof File && x.size > 0);
    if (files.length > 3) throw new Error('單據照片最多 3 個檔案');
    const attachments = await Promise.all(files.map(async (file) => {
      if (!ALLOWED_TYPES.has(file.type) || file.size > MAX_FILE_BYTES) throw new Error('單據只接受 5MB 內的 JPG、PNG、WebP 或 PDF');
      const data = Buffer.from(await file.arrayBuffer());
      if (!signatureOk(file.type, data)) throw new Error('單據檔案內容與格式不符');
      return { fileName: file.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0,180), mimeType: file.type, data };
    }));
    const remindText = String(formData.get('remindFromDate') ?? '');
    const remindFromDate = new Date(`${remindText}T00:00:00+08:00`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(remindText) || Number.isNaN(remindFromDate.getTime())) throw new Error('請選擇提醒日期');
    const vendorId = String(formData.get('vendorId') ?? '').trim() || null;
    const supplierDocumentNumber = String(formData.get('supplierDocumentNumber') ?? '').trim() || null;
    if (source) {
      const batch = await loadVendorBatchOrder(prisma, user, source.vendorId, source.batchId);
      if ('error' in batch) throw new Error(batch.error);
      // Reload the source URL on collisions so the page can route directly to the existing record.
      if ('existing' in batch) throw new Error('這一批已有單據，請核對既有紀錄。');
      if (vendorId !== batch.vendorId || supplierDocumentNumber !== batch.number ||
        items.length !== batch.items.length || batch.items.some((line, i) =>
          line.productId !== items[i].productId || line.quantity !== items[i].quantityGrams)) {
        throw new Error('廠商、單號或品項與原叫貨批次不符，請重新核對。');
      }
    }
    const order = await createPurchaseOrder(prisma, {
      vendorBatchId: source?.batchId,
      vendorId,
      warehouseId: String(formData.get('warehouseId') ?? '').trim(),
      supplierDocumentNumber,
      remindFromDate,
      shippingCostCents: parseMoneyToCents(formData.get('shippingCost'), '運費'),
      packagingCostCents: parseMoneyToCents(formData.get('packagingCost'), '包材費'),
      processingCostCents: parseMoneyToCents(formData.get('processingCost'), '加工費'),
      taxAmountCents: parseMoneyToCents(formData.get('taxAmount'), '稅額'),
      discountAmountCents: parseMoneyToCents(formData.get('discountAmount'), '折扣'),
      note: String(formData.get('note') ?? '').trim() || null,
      createdById: user.userId,
      items,
      attachments,
    });
    await refreshInventoryViews();
    return { ok: true as const, orderId: order.id };
  } catch (error) {
    return { ok: false as const, error: safeError(error, '建立採購單失敗，請核對單據') };
  }
}

export async function submitPurchaseOrderReceipt(formData: FormData) {
  const id = String(formData.get('purchaseOrderId') ?? '');
  const submissionKey = String(formData.get('submissionKey') ?? '');
  try {
    const user = await requireInventoryUser();
    const lineIds = formData.getAll('lineId').map(String);
    const quantities = formData.getAll('receivedGrams').map(String);
    if (lineIds.length !== quantities.length || formData.getAll('batchVersion').length > 1) {
      throw new Error('入庫品項不完整，請重新核對。');
    }
    const result = await receivePurchaseOrder(prisma, id, user.userId, {
      key: submissionKey,
      batchVersion: String(formData.get('batchVersion') ?? '') || undefined,
      lines: lineIds.map((lineId,index) => ({ lineId, quantityGrams: Number(quantities[index] ?? '') })),
    });
    await refreshInventoryViews();
    return { ok: true as const, receiptId: result.receipt.id };
  } catch (error) {
    return { ok: false as const, error: safeError(error, '收貨結果尚未確認，請查看原採購單，避免重複入庫。') };
  }
}

export async function confirmPurchaseOrderReceipt(formData: FormData) {
  const result = await submitPurchaseOrderReceipt(formData);
  if (result.ok) redirect('/inventory/purchases/' + encodeURIComponent(result.receiptId) + '?received=1');
  const id = encodeURIComponent(String(formData.get('purchaseOrderId') ?? ''));
  const query = new URLSearchParams({ submissionKey: String(formData.get('submissionKey') ?? ''), error: result.error });
  redirect('/inventory/purchase-orders/' + id + '?' + query);
}

export async function uploadPurchaseOrderAttachment(formData: FormData) {
  const id = String(formData.get('purchaseOrderId') ?? '').trim();
  let destination = `/inventory/purchase-orders/${id}`;
  try {
    await requireInventoryUser();
    const order = await prisma.purchaseOrder.findUnique({ where: { id }, select: { id: true, status: true, _count: { select: { attachments: true } } } });
    if (!order) throw new Error('找不到採購單');
    if (order.status !== 'pending_receipt') throw new Error('僅待收貨採購單可補上單據');
    const files = formData.getAll('attachments').filter((x): x is File => x instanceof File && x.size > 0);
    if (!files.length) throw new Error('請選擇單據照片');
    if (order._count.attachments + files.length > 3) throw new Error('每筆採購單最多 3 份單據');
    const attachments = await Promise.all(files.map(async (file) => {
      if (!ALLOWED_TYPES.has(file.type) || file.size > MAX_FILE_BYTES) throw new Error('單據只接受 5MB 內的 JPG、PNG、WebP 或 PDF');
      const data = Buffer.from(await file.arrayBuffer());
      if (!signatureOk(file.type, data)) throw new Error('單據檔案內容與格式不符');
      return { purchaseOrderId: id, fileName: file.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0,180), mimeType: file.type, sizeBytes: data.byteLength, sha256: createHash('sha256').update(data).digest('hex'), data };
    }));
    await prisma.$transaction(async (tx) => {
      const current = await tx.purchaseOrder.findUnique({ where: { id }, select: { status: true, _count: { select: { attachments: true } } } });
      if (!current || current.status !== 'pending_receipt' || current._count.attachments + attachments.length > 3) throw new Error('採購單已變更，請重新整理');
      await tx.purchaseOrderAttachment.createMany({ data: attachments });
    });
    revalidatePath(destination);
    destination += '?uploaded=1';
  } catch (error) {
    destination += `?error=${encodeURIComponent(safeError(error, '上傳單據失敗'))}`;
  }
  redirect(destination);
}

export async function cancelPendingOrder(id: string, reason: string): Promise<{ ok: boolean; message: string }> {
  try {
    const user = await requireInventoryUser();
    const { cancelUnreceivedPurchaseOrder } = await import('@/lib/inventory/cancel-purchase-order');
    await cancelUnreceivedPurchaseOrder(prisma, id, reason, user.userId);
    await refreshInventoryViews();
    return { ok: true, message: '已作廢' };
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const allowed = ['你沒有採購入庫權限', '請填寫 1 至 500 字的作廢原因', '找不到採購單', '此單已有收貨紀錄或已完成，不能作廢；請由管理員核對入庫與成本'];
    return { ok: false, message: allowed.includes(message) ? message : '作廢結果尚未確認，請重新載入原單核對狀態後再操作。' };
  }
}
