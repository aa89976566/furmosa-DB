import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { AUTOMATION_JOB_TYPES } from '@/lib/automation/job-types';
import { previewOrdersIntent } from '@/lib/line/receipt-launch';
import { refillPaidCard } from '@/lib/line/refill-order-card';
import { gatewayReviewWhere } from './payment-review';
import { isIsolatedPreview } from './preview-payment-reconciliation';

// This is a separate, opt-in adapter for the isolated Preview's existing outbox.
// The server chooses one order and start time. No form, URL, webhook body or
// LIFF state can choose an account, enable dispatch, or change the deadline.
function approval() {
  return process.env.LINE_PREVIEW_PAID_RECEIPT ?? 'cmy5x5cd60002l8njbz6b5gdk@1798380228000';
}

export function previewReceiptOrder() {
  const match = /^(c[a-z0-9]{24})@(\d{13})$/.exec(approval() ?? '');
  if (!match || !isIsolatedPreview() || !previewOrdersIntent('fm_refill_orders') ||
      process.env.LINE_LOGIN_CHANNEL_ID !== '2011004252' ||
      !process.env.LINE_PREVIEW_CHANNEL_ACCESS_TOKEN?.trim()) return null;
  const elapsed = Date.now() - Number(match[2]);
  return elapsed >= 0 && elapsed < 30 * 60_000 ? match[1] : null;
}

type Db = Pick<Prisma.TransactionClient, 'automationJob' | 'refillOrder' | 'customer'>;
const keyFor = (id: string) => 'line:refill-paid:' + id;
const jobFields = (id: string) => ({
  jobKey: keyFor(id), type: AUTOMATION_JOB_TYPES.refillPaidLine,
  entityType: 'refill_order', entityId: id,
});
const pristine = { status: 'pending', attempts: 0, lockedUntil: null, completedAt: null, lastError: null };

async function inspect(db: Db, id: string) {
  const job = await db.automationJob.findUnique({
    where: { jobKey: keyFor(id) },
    select: { id: true, type: true, entityId: true, entityType: true, status: true, attempts: true,
      completedAt: true, lockedUntil: true, lastError: true, payload: true },
  });
  const payload = job?.payload;
  if (!job || job.entityId !== id || job.type !== AUTOMATION_JOB_TYPES.refillPaidLine ||
      job.entityType !== 'refill_order' || !payload || typeof payload !== 'object' ||
      Array.isArray(payload) || Object.keys(payload).length !== 1 || payload.refillOrderId !== id)
    return { state: 'wrong-job' } as const;
  const result = { jobId: job.id, attempts: job.attempts };
  if (job.status === 'completed' && job.completedAt) return { ...result, state: 'completed' } as const;
  if (job.status !== 'pending' || job.attempts || job.lockedUntil || job.completedAt || job.lastError)
    return { ...result, state: 'held' } as const;

  const order = await db.refillOrder.findUnique({
    where: { id, status: 'paid_waiting_return', paidAt: { not: null }, completedAt: null,
      deliveryMode: 'first', orderType: 'first', baseAmount: 129, totalAmount: 129, extraAmount: 0,
      merchantId: 'merchant_haohao', merchant: { merchantId: 'MER-0029', name: '好好寵物美容' },
      requestedFlavour: { name: '菜菜雞' }, customer: { customerId: 'furmosa-9903', lineUserId: { not: null } },
      auditLogs: { none: gatewayReviewWhere } },
    select: { id: true, paidAt: true, totalAmount: true, customerId: true,
      customer: { select: { lineUserId: true } }, merchant: { select: { name: true } },
      requestedFlavour: { select: { name: true } },
      payments: { select: { purpose: true, provider: true, paidAt: true, status: true, amount: true,
        merchantTradeNo: true, providerTradeNo: true, callbackPayload: true } } },
  });
  if (!order?.paidAt || !order.requestedFlavour || order.payments.length !== 1)
    return { ...result, state: 'wrong-order' } as const;
  const [p] = order.payments;
  const proof = p.callbackPayload;
  if (!p.paidAt || p.status !== 'paid' || p.provider !== 'ecpay' || p.purpose !== 'refill' ||
      p.amount !== order.totalAmount || !p.providerTradeNo || !proof || typeof proof !== 'object' ||
      Array.isArray(proof) || proof.MerchantID !== '3002607' || proof.TradeAmt !== '129' ||
      proof.CustomField1 !== id || proof.MerchantTradeNo !== p.merchantTradeNo || proof.TradeNo !== p.providerTradeNo ||
      !(proof.RtnCode === '1' && proof.SimulatePaid === '0' || proof.TradeStatus === '1' && proof.RtnCode === undefined))
    return { ...result, state: 'wrong-payment' } as const;
  const to = order.customer.lineUserId;
  if (!to || !/^U[0-9a-f]{32}$/i.test(to)) return { ...result, state: 'wrong-member' } as const;
  const owners = await db.customer.findMany({ where: { lineUserId: to }, select: { id: true }, take: 2 });
  if (owners.length !== 1 || owners[0].id !== order.customerId)
    return { ...result, state: 'wrong-member' } as const;
  const message = refillPaidCard({
    id, paidAt: order.paidAt, storeName: order.merchant.name, totalAmount: order.totalAmount,
    flavourName: order.requestedFlavour.name, deliveryMode: 'first',
  }, true);
  return { ...result, state: 'ready', to, message } as const;
}

// Stable per outbox key, also across process restarts. Never retry a push
// when delivery is uncertain; a timeout requires an operator check.
function requestKey(id: string) {
  const bytes = createHash('sha256').update('preview-receipt/' + keyFor(id)).digest();
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return bytes.toString('hex', 0, 16).replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, '$1-$2-$3-$4-$5');
}

async function line(path: 'info' | 'message/validate/push' | 'message/push', id: string, body?: object) {
  if (id !== previewReceiptOrder()) throw Error('Preview closed');
  const token = process.env.LINE_PREVIEW_CHANNEL_ACCESS_TOKEN!.trim();
  return fetch('https://api.line.me/v2/bot/' + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4500),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      ...(path === 'message/push' ? { 'X-Line-Retry-Key': requestKey(id) } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

export async function inspectPreviewReceipt() {
  const id = previewReceiptOrder();
  if (!id) return null;
  const row = await inspect(prisma, id);
  return { state: row.state, attempts: 'attempts' in row ? row.attempts : null };
}

export async function dispatchPreviewReceipt(id: string, jobId?: string) {
  if (id !== previewReceiptOrder()) return 'disabled';
  const original = await inspect(prisma, id);
  if (original.state !== 'ready') return original.state;
  if (jobId && jobId !== original.jobId) return 'wrong-job';
  try {
    const info = await line('info', id);
    if (!info.ok || (await info.json()).basicId !== '@333huqke') return 'wrong-bot';
    const validation = await line('message/validate/push', id, { messages: [original.message] });
    if (!validation.ok) return 'invalid-card';
  } catch { return 'preflight-failed'; }

  // Claim the existing job atomically, never enqueue another. A crash after
  // the claim must not make it eligible for the bulk runner's lease recovery.
  const ticket = await prisma.$transaction(async tx => {
    const fresh = await inspect(tx, id);
    if (fresh.state !== 'ready' || fresh.jobId !== original.jobId || fresh.to !== original.to ||
        JSON.stringify(fresh.message) !== JSON.stringify(original.message) || previewReceiptOrder() !== id) return null;
    const claim = await tx.automationJob.updateMany({
      where: { id: fresh.jobId, ...jobFields(id), ...pristine, nextAttemptAt: { lte: new Date() },
        payload: { equals: { refillOrderId: id } } },
      data: { status: 'processing', attempts: { increment: 1 } },
    });
    return claim.count === 1 ? fresh : null;
  });
  if (!ticket) return 'skipped';
  let accepted = false;
  try {
    const result = await line('message/push', id, { to: ticket.to, messages: [ticket.message] });
    accepted = result.status === 200 || (result.status === 409 && !!result.headers.get('x-line-accepted-request-id'));
  } catch { /* No retry after an ambiguous response. */ }
  const done = await prisma.automationJob.updateMany({
    where: { id: ticket.jobId, ...jobFields(id), status: 'processing', attempts: 1, lockedUntil: null },
    data: accepted ? { status: 'completed', completedAt: new Date() } :
      { status: 'manual_required', lastError: 'Preview LINE 回應未確認，請勿重送。' },
  });
  return accepted && done.count === 1 ? 'accepted' : 'review';
}

// Read-only identity check for the temporary, admin-gated phone test page.
export async function testBotReady(orderId: string) {
  if (orderId !== previewReceiptOrder()) return false;
  try {
    const bot = await line('info', orderId);
    return bot.ok && (await bot.json()).basicId === '@333huqke';
  } catch { return false; }
}
