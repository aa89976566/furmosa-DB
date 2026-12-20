import type { Prisma } from '@prisma/client';
import targets from '@/config/deployment-targets.json';
import {
  isEcpayCheckoutAllowed, isEcpayConfigured, isPreviewCardRun, previewCardMemberAllowed,
} from '@/lib/payments/ecpay/config';
import { prisma } from '@/lib/prisma';
import { gatewayReviewWhere, paymentReviewDate, TIMEOUT_REVIEW as REVIEW_ACTION } from '@/lib/refill/payment-review';
import { writeRefillAudit } from '@/lib/refill/audit';
import {
  claimAndReconcileRefillPayment, REFILL_QUERY_INTERVAL_MS,
} from '@/lib/refill/payment-reconciliation';
import { priorCardTrialId, trialKey, trialPrefix } from '@/lib/refill/preview-card';

// Preview trial only. After 30 minutes a final inconclusive query requests
// human review. Neither the timeout nor a gateway error proves non-payment.
const REVIEW_AFTER_MS = 3 * REFILL_QUERY_INTERVAL_MS;
const BATCH_SIZE = 2;

function usesPreviewDatabase() {
  // Match the database actually selected by lib/prisma.ts at runtime.
  const value = process.env.DATABASE_URL?.trim() || process.env.POSTGRES_PRISMA_URL?.trim() ||
    process.env.POSTGRES_URL?.trim();
  if (!value) return false;
  try {
    const url = new URL(value);
    const { projectRef, databaseName } = targets.preview.database;
    const direct = url.hostname === `db.${projectRef}.supabase.co`;
    const pooled = url.hostname.endsWith('.pooler.supabase.com') &&
      decodeURIComponent(url.username) === `postgres.${projectRef}`;
    return ['postgres:', 'postgresql:'].includes(url.protocol) && (direct || pooled) &&
      decodeURIComponent(url.pathname) === `/${databaseName}`;
  } catch {
    return false;
  }
}

export function isIsolatedPreview() {
  return process.env.APP_ENV === 'preview' && process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_GIT_COMMIT_REF === 'codex/rf1216' &&
    process.env.EXTERNAL_EFFECTS_MODE === 'disabled' && usesPreviewDatabase();
}

function previewLookupEnabled() {
  return isIsolatedPreview() && isPreviewCardRun() && isEcpayCheckoutAllowed() && isEcpayConfigured();
}

export function trialEnabled() {
  return process.env.ECPAY_PREVIEW_RECONCILE_ENABLED === 'true' && previewLookupEnabled();
}

// The HQ audit page checks its existing role gate first. Reviews stay readable
// after the trial expires, but a delayed settlement removes the row from view.
export async function listPreviewRefillPaymentReviews() {
  if (!isIsolatedPreview()) return null;
  return prisma.paymentOrder.findMany({
    where: {
      provider: 'ecpay', purpose: 'refill', status: 'pending', paidAt: null,
      auditLogs: { some: { action: REVIEW_ACTION, actorType: 'system', success: false } },
      NOT: { auditLogs: { some: gatewayReviewWhere } },
      refillOrder: {
        status: 'payment_pending', paidAt: null,
        payments: { none: { status: { in: ['paid', 'duplicate_paid'] } } },
      },
    },
    select: { refillOrderId: true, merchantTradeNo: true, amount: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 50,
  });
}

// Payment attempts, not notification rows, are the unit of review. Keep the
// accepted receipt and all raw callback details out of the exception list.
export async function listPreviewRefillPaymentConflicts() {
  if (!isIsolatedPreview()) return null;
  const rows = await prisma.paymentOrder.findMany({
    where: {
      provider: 'ecpay', purpose: { in: ['refill', 'extra_topup'] }, status: { not: 'paid' },
      OR: [{ status: 'duplicate_paid' }, { auditLogs: { some: gatewayReviewWhere } }],
    },
    select: {
      refillOrderId: true, merchantTradeNo: true, amount: true, purpose: true, status: true,
      createdAt: true, paidAt: true,
      refillOrder: { select: { merchantId: true } },
      auditLogs: {
        where: gatewayReviewWhere, orderBy: { createdAt: 'asc' },
        select: { action: true, merchantId: true, refillOrderId: true, createdAt: true },
      },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 50,
  });
  return rows.flatMap(row => {
    const evidence = row.auditLogs.find(item => item.refillOrderId === row.refillOrderId &&
      item.merchantId === row.refillOrder.merchantId);
    const duplicate = row.status === 'duplicate_paid';
    if (!duplicate && !evidence) return [];
    return [{
      refillOrderId: row.refillOrderId, merchantTradeNo: row.merchantTradeNo,
      amount: row.amount, purpose: row.purpose, occurredAt: paymentReviewDate(row, evidence?.createdAt),
      reason: duplicate || evidence?.action === 'ecpay_duplicate_payment_requires_refund'
        ? '同筆預購有第二筆成功款' : '訂單與成功付款不符',
    }];
  });
}

// Manual reads can still show the local order when the pilot is off. Only
// a matching, unreviewed attempt may consume the pilot's gateway lookup.
export function previewOwnerLookupScope(customerId: string, merchantTradeNo: string) {
  if (!previewLookupEnabled() || !/^RF[A-Z0-9]{6,18}$/.test(merchantTradeNo)) return null;
  const trial = previewPaymentScope();
  if (!trial) return null;
  const { scope, prior } = trial;
  return {
    ...scope,
    AND: {
      merchantTradeNo,
      refillOrder: { customerId, ...(prior && { idempotencyKey: trialKey(customerId, prior) }) },
    },
  };
}

// Whichever lookup won the shared cooldown must also handle an overdue result.
// Re-check the pilot and exact owner/order inside the same locked read for both paths.
export async function reviewUnconfirmedPreviewPayment(
  attempt: { id: string; createdAt: Date; merchantTradeNo: string },
  refillOrderId: string,
  customerId: string,
  claimedAt: Date,
) {
  if (claimedAt.getTime() - attempt.createdAt.getTime() < REVIEW_AFTER_MS || !trialEnabled()) return false;
  const scope = previewOwnerLookupScope(customerId, attempt.merchantTradeNo);
  if (!scope) return false;
  const paymentOrderId = attempt.id;
  return prisma.$transaction(async tx => {
    // A verified callback may have settled while the query was in flight.
    await tx.$queryRaw`SELECT id FROM refill_orders WHERE id = ${refillOrderId} FOR UPDATE`;
    const unresolved = await tx.paymentOrder.findFirst({
      where: { ...scope, id: paymentOrderId, refillOrderId, updatedAt: claimedAt },
      select: { id: true },
    });
    if (!unresolved) return false;
    const jobKey = `preview:refill-payment-review:${paymentOrderId}`;
    await tx.automationJob.upsert({
      where: { jobKey }, update: {},
      create: {
        jobKey, type: 'refill.payment_review', status: 'manual_required',
        entityType: 'refill_order', entityId: refillOrderId,
        payload: { refillOrderId, paymentOrderId },
        lastError: '綠界測試付款超過 30 分鐘仍未確認，請客服核對原單，勿重複收款。',
      },
    });
    await writeRefillAudit(tx, {
      action: REVIEW_ACTION, actorType: 'system', success: false,
      refillOrderId, paymentOrderId, detail: { reviewAfterMinutes: REVIEW_AFTER_MS / 60_000 },
    });
    return true;
  });
}

function previewPaymentScope() {
  const members = (process.env.ECPAY_PREVIEW_TEST_MEMBERS ?? '').split(',').filter(Boolean);
  if (!members.length) return null;
  const prior = priorCardTrialId();
  // Mirror the isolated one-time card pilot. Only its new pending first jars
  // are eligible, never a prior purchase, top-up or another merchant's trade.
  const scope: Prisma.PaymentOrderWhereInput = {
    provider: 'ecpay', purpose: 'refill', amount: 129, status: 'pending', paidAt: null,
    merchantTradeNo: { startsWith: 'RF' },
    auditLogs: { none: { action: REVIEW_ACTION } },
    refillOrder: {
      status: 'payment_pending', paidAt: null, orderType: 'first', deliveryMode: 'first',
      baseAmount: 129, totalAmount: 129, extraAmount: 0,
      customer: { customerId: { in: members } },
      merchant: { name: '好好寵物美容' }, requestedFlavour: { name: '菜菜雞' },
      payments: { none: { status: { in: ['paid', 'duplicate_paid'] } } },
      ...(prior && {
        id: { not: prior }, idempotencyKey: { startsWith: trialPrefix, endsWith: ':' + prior },
      }),
    },
  };
  return { scope, prior };
}

// Continue past malformed rows without modifying them. The cursor is a
// snapshot of the last row, not a reference to a timestamp a claim can move.
async function* duePayments(scope: Prisma.PaymentOrderWhereInput, started: number) {
  const due = new Date(started - REFILL_QUERY_INTERVAL_MS);
  let after: { id: string; updatedAt: Date } | undefined;
  while (Date.now() - started < 20_000 && trialEnabled()) {
    const page = await prisma.paymentOrder.findMany({
      where: {
        ...scope, createdAt: { lte: due }, updatedAt: { lte: due },
        ...(after && { OR: [
          { updatedAt: { gt: after.updatedAt } },
          { updatedAt: after.updatedAt, id: { gt: after.id } },
        ] }),
      },
      orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }], take: BATCH_SIZE,
      select: {
        id: true, merchantTradeNo: true, provider: true, purpose: true, amount: true,
        createdAt: true, updatedAt: true, status: true, callbackPayload: true,
        refillOrder: { select: {
          id: true, status: true, customerId: true, idempotencyKey: true,
          customer: { select: { customerId: true } },
        } },
      },
    });
    yield* page;
    if (page.length < BATCH_SIZE) return;
    after = page[page.length - 1];
  }
}

/** Standalone consumer. No LINE delivery, order creation or checkout here. */
export async function processPreviewRefillPayments(onlyPaymentId?: string) {
  if (!trialEnabled()) return null;
  const trial = previewPaymentScope();
  if (!trial) return null;
  const { scope, prior } = trial;
  if (onlyPaymentId !== undefined) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(onlyPaymentId)) return null;
    scope.id = onlyPaymentId;
  }
  const started = Date.now();
  const result = { examined: 0, queried: 0, updated: 0, manualReview: 0, errors: 0 };
  // Only a signed single-payment tick needs a receipt. Keep the cron response unchanged.
  const tick = onlyPaymentId ? { suffix: '', outcome: 'skipped' } : null;
  let remaining = BATCH_SIZE;
  for await (const attempt of duePayments(scope, started)) {
    // Leave room for the gateway timeout and the existing settlement transaction.
    if (Date.now() - started >= 20_000 || !trialEnabled()) break;
    result.examined++;
    const order = attempt.refillOrder;
    if (!previewCardMemberAllowed(order.customer.customerId) ||
        !/^RF[A-Z0-9]{6,18}$/.test(attempt.merchantTradeNo) ||
        (prior && (order.id === prior || order.idempotencyKey !== trialKey(order.customerId, prior)))) continue;
    const exactScope = previewOwnerLookupScope(order.customerId, attempt.merchantTradeNo);
    if (!exactScope) continue;
    if (tick && order.id.length > 4 && /^[a-zA-Z0-9_-]{4}$/.test(order.id.slice(-4))) {
      tick.suffix = order.id.slice(-4);
    }
    const now = new Date();
    remaining--;
    try {
      const outcome = await claimAndReconcileRefillPayment({
        orderId: order.id, customerId: order.customerId, orderStatus: order.status,
        attempt, now, scope: exactScope,
      });
      if (outcome) {
        result.queried++;
        if (tick) tick.outcome = outcome.updated ? 'updated' : outcome.reason === 'pending' ? 'pending' :
          outcome.reason === 'unverified' ? 'unverified' : 'skipped';
        if (outcome.updated) result.updated++;
        else if (await reviewUnconfirmedPreviewPayment(attempt, order.id, order.customerId, now)) {
          result.manualReview++;
        }
      }
    } catch {
      // Retain the cooldown on failures. Do not expose provider or database details.
      result.errors++;
    }
    if (!remaining) break;
  }
  return { ...result, ...(tick && { tick }) };
}
