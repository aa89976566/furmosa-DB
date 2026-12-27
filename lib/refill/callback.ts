import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { verifyCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig } from '@/lib/payments/ecpay/config';
import { assertTransition } from '@/lib/refill/transitions';
import { writeRefillAudit } from '@/lib/refill/audit';
import { blockingRefillPayments, isDefiniteRefillFailure, isUnresolvedRefillPayment } from '@/lib/refill/payment-state';
import { amountsAfterExtraTopup, REFILL_PRICES, type RefillOrderStatus } from '@/lib/refill/constants';
import {
  enqueueRefillPaidNotification,
  safelyAttemptAutomationJob,
} from '@/lib/automation/line-jobs';
import { appendFinancialEventTx } from '@/lib/finance/append-financial-event';
import { runAfterReply } from '@/lib/line/defer';

export type EcpayCallbackParams = Record<string, string>;
type Result = { ack: string; updated: boolean; reason?: string };
type Settlement = {
  source: 'callback' | 'query';
  status: 'pending' | 'paid' | 'failed';
  params: EcpayCallbackParams;
};

function ignored(reason: string, ack = '1|OK'): Result {
  return { ack, updated: false, reason };
}

/** Keep only reconciliation fields. Never persist the MAC, card digits or arbitrary extra fields. */
function paymentDetails({ params, source }: Settlement) {
  const keys = [
    'MerchantID', 'MerchantTradeNo', 'TradeNo', 'TradeAmt', 'CustomField1',
    'SimulatePaid', 'PaymentType', 'PaymentDate', 'TradeDate',
    'gwsr', 'eci', 'process_date',
    ...(source === 'callback' ? ['RtnCode', 'RtnMsg'] : ['TradeStatus']),
  ];
  return Object.fromEntries(keys.filter(key => params[key] !== undefined).map(key => [key, params[key]]));
}

/** 綠界 ReturnURL 收到通知後回覆 1|OK，與是否入帳分開判斷。 */
export async function handleEcpayCallback(params: EcpayCallbackParams): Promise<Result> {
  let cfg;
  try {
    cfg = getEcpayConfig();
  } catch {
    return ignored('config', '0|ConfigError');
  }
  if (!verifyCheckMacValue(params, cfg.hashKey, cfg.hashIV)) {
    await writeRefillAudit(prisma, {
      action: 'ecpay_callback_mac_failed',
      actorType: 'ecpay',
      success: false,
      detail: { merchantTradeNo: params.MerchantTradeNo, rtnCode: params.RtnCode },
    }).catch(() => undefined);
    return ignored('mac', '0|CheckMacValueError');
  }
  if (params.MerchantID !== cfg.merchantId) return ignored('merchant', '0|MerchantError');
  if (params.SimulatePaid !== '0') return ignored('simulation');
  if (!params.MerchantTradeNo?.trim() || !params.TradeNo?.trim()) {
    return ignored('trade', '0|MissingTradeNo');
  }
  if (!params.CustomField1?.trim()) return ignored('order', '0|OrderError');
  if (!/^\d+$/.test(params.RtnCode ?? '')) return ignored('code', '0|ResultError');

  return settleVerified({
    source: 'callback',
    status: params.RtnCode === '1' ? 'paid' : isDefiniteRefillFailure(params.RtnCode) ? 'failed' : 'pending',
    params,
  });
}

// QueryTradeInfo uses TradeStatus, not RtnCode. Only an authenticated response
// from the gateway may enter this path. Offline methods still need ReturnURL.
// https://developers.ecpay.com.tw/2890/ and https://developers.ecpay.com.tw/5686/
export async function reconcileRefillTrade(input: {
  merchantTradeNo: string;
  amount: number;
  orderId: string;
}): Promise<Result> {
  const { queryVerifiedRefillTrade } = await import('@/lib/payments/ecpay/query-line-shop-trade');
  const params = await queryVerifiedRefillTrade(input);
  if (!params) return ignored('unverified');
  if (params.TradeStatus === '10200095') {
    // An abandoned trade may have no provider number. The signed merchant
    // trade number, CustomField1, merchant and amount have already matched.
    return settleVerified({ source: 'query', status: 'failed', params });
  }
  if (params.TradeStatus !== '1' || !params.TradeNo?.trim() ||
      !['Credit_CreditCard', 'TWQR_OPAY'].includes(params.PaymentType) ||
      !isPaymentDate(params.PaymentDate)) return ignored('pending');
  return settleVerified({ source: 'query', status: 'paid', params });
}

function isPaymentDate(value: string) {
  if (!/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(value ?? '')) return false;
  const stamp = value.replaceAll('/', '-').replace(' ', 'T');
  const date = new Date(stamp + 'Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === stamp;
}

/** Lock the order before reading or claiming the attempt, as in checkout and cancellation. */
async function applySettlement(
  tx: Prisma.TransactionClient,
  settlement: Settlement,
  uniqueConflict?: unknown,
): Promise<Result & { notificationJobId?: string }> {
  const { params, status, source } = settlement;
  const tradeNo = params.MerchantTradeNo;
  const orderId = params.CustomField1;
  await tx.$queryRaw`SELECT id FROM refill_orders WHERE id = ${orderId} FOR UPDATE`;
  const payment = await tx.paymentOrder.findUnique({
    where: { merchantTradeNo: tradeNo },
    include: { refillOrder: true },
  });
  if (!payment) {
    await writeRefillAudit(tx, {
      action: 'ecpay_callback_unknown_trade',
      actorType: 'ecpay',
      success: false,
      detail: { merchantTradeNo: tradeNo },
    });
    return ignored('unknown_trade');
  }

  const refill = payment.refillOrder;
  const providerTradeNo = params.TradeNo?.trim() || null;
  if (payment.provider !== 'ecpay' || payment.merchantTradeNo !== tradeNo ||
      payment.refillOrderId !== orderId || refill.id !== orderId ||
      (payment.purpose !== 'refill' && payment.purpose !== 'extra_topup') ||
      (payment.providerTradeNo && providerTradeNo && payment.providerTradeNo !== providerTradeNo)) {
    return ignored('order', '0|OrderError');
  }
  const audit = {
    refillOrderId: orderId,
    paymentOrderId: payment.id,
    merchantId: refill.merchantId,
    actorType: 'ecpay' as const,
  };
  const expected = payment.purpose === 'refill' ? refill.baseAmount : REFILL_PRICES.extraTopup;
  if (!Number.isSafeInteger(expected) || expected < 1 ||
      payment.amount !== expected || params.TradeAmt !== String(expected)) {
    await writeRefillAudit(tx, {
      ...audit,
      action: 'ecpay_amount_mismatch',
      success: false,
      detail: { tradeAmt: params.TradeAmt, expected, merchantTradeNo: tradeNo },
    });
    return ignored('amount', '0|AmountError');
  }
  if (payment.status === 'paid' || payment.status === 'duplicate_paid') {
    if (payment.status === 'paid' && status === 'paid' && source === 'callback') {
      await writeRefillAudit(tx, {
        ...audit, action: 'ecpay_callback_duplicate', detail: { merchantTradeNo: tradeNo },
      });
    }
    return ignored('duplicate');
  }

  const now = new Date();
  const where = { id: payment.id, status: payment.status };
  const data = {
    providerTradeNo: providerTradeNo ?? payment.providerTradeNo,
    callbackPayload: paymentDetails(settlement),
  };
  const detail = {
    source, purpose: payment.purpose, amount: payment.amount, merchantTradeNo: tradeNo,
    providerTradeNo: data.providerTradeNo,
    ...(source === 'query' ? { tradeStatus: params.TradeStatus } : { rtnCode: params.RtnCode }),
  };
  // This order is already locked. Keep the first evidence for a late success,
  // but do not convert the same provider notice into a new case on redelivery.
  async function recordException(action: string, context: Record<string, string> = {}) {
    if (!data.providerTradeNo) throw new Error('Missing verified trade reference');
    const previous = await tx.refillAuditLog.findFirst({
      where: {
        ...audit, action, success: false,
        detail: { path: ['providerTradeNo'], equals: data.providerTradeNo },
      },
      select: { id: true },
    });
    if (!previous) await writeRefillAudit(tx, {
      ...audit, action, success: false, detail: { ...detail, ...context },
    });
  }
  const otherAttempts = {
    refillOrderId: orderId,
    purpose: payment.purpose,
    id: { not: payment.id },
  };
  if (status === 'paid') {
    const winner = await tx.paymentOrder.findFirst({
      where: { ...otherAttempts, status: 'paid' },
      select: { id: true },
    });
    if (winner) {
      const claimed = await tx.paymentOrder.updateMany({
        where,
        data: { ...data, status: 'duplicate_paid', paidAt: now },
      });
      if (claimed.count !== 1) return ignored('duplicate');
      await writeRefillAudit(tx, {
        ...audit,
        action: 'ecpay_duplicate_payment_requires_refund',
        success: false,
        detail: {
          ...detail, winningPaymentOrderId: winner.id,
          ...(uniqueConflict ? { detectedBy: 'paid_unique_index' } : {}),
        },
      });
      return { ack: '1|OK', updated: true, reason: 'duplicate_payment_requires_refund' };
    }
    if (uniqueConflict) throw uniqueConflict;
  }

  if (!isUnresolvedRefillPayment(payment)) {
    if (status === 'paid') {
      await recordException('ecpay_closed_payment_requires_review');
    }
    return ignored('not_pending');
  }
  if (status === 'pending') {
    if (payment.status === 'pending' && payment.providerTradeNo) return ignored('pending');
    const claimed = await tx.paymentOrder.updateMany({ where, data: { ...data, status: 'pending' } });
    if (claimed.count !== 1) return ignored('duplicate');
    await writeRefillAudit(tx, { ...audit, action: 'ecpay_payment_pending', detail });
    return ignored('pending');
  }
  if (status === 'failed') {
    const claimed = await tx.paymentOrder.updateMany({ where, data: { ...data, status: 'failed' } });
    if (claimed.count !== 1) return ignored('duplicate');
    if (payment.purpose === 'refill' && refill.status === 'payment_pending' && !refill.paidAt) {
      const others = await tx.paymentOrder.findMany({
        where: otherAttempts,
        select: { status: true, callbackPayload: true },
      });
      if (!blockingRefillPayments({ paidAt: refill.paidAt, payments: others })) {
        assertTransition('payment_pending', 'payment_failed');
        await tx.refillOrder.update({
          where: { id: orderId, status: 'payment_pending' },
          data: { status: 'payment_failed' },
        });
      }
    }
    await writeRefillAudit(tx, { ...audit, action: 'ecpay_payment_failed', success: false, detail });
    return { ack: '1|OK', updated: true, reason: 'failed' };
  }

  const topup = payment.purpose === 'extra_topup';
  const canSettle = topup
    ? refill.status === 'awaiting_extra_payment' && refill.orderType === 'exchange' &&
      refill.deliveryMode === 'exchange' && !!refill.paidAt &&
      refill.baseAmount === REFILL_PRICES.exchange && refill.totalAmount === refill.baseAmount &&
      refill.extraAmount === 0 && !!await tx.paymentOrder.findFirst({
        where: { refillOrderId: orderId, purpose: 'refill', status: 'paid', amount: REFILL_PRICES.exchange },
        select: { id: true },
      })
    : !refill.paidAt && refill.totalAmount === refill.baseAmount && refill.extraAmount === 0 &&
      ['payment_pending', 'draft', 'payment_failed'].includes(refill.status);
  if (!canSettle) {
    await recordException('ecpay_order_requires_review', { orderStatus: refill.status });
    return ignored('order_status');
  }

  const claimed = await tx.paymentOrder.updateMany({
    where,
    data: { ...data, status: 'paid', paidAt: now },
  });
  if (claimed.count !== 1) return ignored('not_pending');
  assertTransition(refill.status as RefillOrderStatus, 'paid_waiting_return');
  const top = amountsAfterExtraTopup(refill.baseAmount);
  // A settled top-up removes the need to hand over the original jar. Never
  // consume ownership or unlock a different reservation, including on replay.
  let released = false;
  if (topup && refill.oldContainerSerial) {
    if (!refill.oldContainerReturnedAt) {
      const result = await tx.jarCode.updateMany({
        where: {
          code: refill.oldContainerSerial, lockedByRefillOrderId: orderId,
          redeemedByCustomerId: refill.customerId, status: { in: ['used', 'issued'] }, returnedAt: null,
        },
        data: { lockedByRefillOrderId: null },
      });
      released = result.count === 1;
    }
    await writeRefillAudit(tx, {
      ...audit, serial: refill.oldContainerSerial, success: released,
      action: released ? 'topup_released_old_jar' : 'topup_reservation_requires_review',
    });
  }
  await tx.refillOrder.update({
    where: { id: orderId, status: refill.status },
    data: topup ? {
      status: 'paid_waiting_return',
      deliveryMode: 'first',
      ...(released ? { oldContainerSerial: null } : {}),
      extraAmount: top.extraAmount,
      totalAmount: top.totalAmount,
      missingContainerNote: refill.missingContainerNote
        ? `${refill.missingContainerNote}；已補差額`
        : '已補差額 NT$30',
    } : { status: 'paid_waiting_return', paidAt: now },
  });
  await appendFinancialEventTx(tx, {
    orderId: null,
    refillOrderId: orderId,
    merchantId: refill.merchantId,
    sourceKind: 'refill',
    eventType: 'payment_confirmed',
    amountTwd: payment.amount,
    idempotencyKey: `refill:${payment.id}:payment_confirmed`,
    occurredAt: now,
    actorType: 'ecpay',
    actorId: null,
    metadata: {
      paymentOrderId: payment.id, purpose: payment.purpose,
      merchantTradeNo: tradeNo, providerTradeNo,
    },
  });
  await writeRefillAudit(tx, { ...audit, action: 'ecpay_payment_paid', detail });
  const job = await enqueueRefillPaidNotification(orderId, tx, payment.purpose);
  return { ack: '1|OK', updated: true, notificationJobId: job.id };
}

// A cold connection plus the ledger, audit and outbox writes exceeded Prisma's
// 5 s default. Keep them atomic and scope the larger budget to settlement only.
const settlementOptions = { timeout: 15_000, maxWait: 5_000 };

async function settleVerified(settlement: Settlement): Promise<Result> {
  let outcome;
  try {
    outcome = await prisma.$transaction(tx => applySettlement(tx, settlement), settlementOptions);
  } catch (error) {
    if (settlement.status !== 'paid' || !error || typeof error !== 'object' ||
        !('code' in error) || error.code !== 'P2002') throw error;
    // A competing writer may have won the paid-only index. Re-lock and verify
    // the winner before flagging a second charge. Other conflicts must propagate.
    outcome = await prisma.$transaction(tx => applySettlement(tx, settlement, error), settlementOptions);
  }
  const { notificationJobId, ...result } = outcome;
  if (notificationJobId && process.env.VERCEL_ENV !== 'preview') {
    await safelyAttemptAutomationJob(notificationJobId);
  } else if (notificationJobId && settlement.status === 'paid' && process.env.VERCEL_ENV === 'preview') {
    // The verified transaction already enqueued the job. Never delay the
    // gateway ACK, start a batch worker or treat a browser visit as payment.
    const id = settlement.params.CustomField1;
    runAfterReply(import('./preview-paid-receipt').then(async ({ dispatchPreviewReceipt, previewReceiptOrder }) => {
      const status = await dispatchPreviewReceipt(id, notificationJobId);
      if (id === previewReceiptOrder()) console.info('preview: paid receipt ' + status);
    }).catch(() => { console.warn('preview: paid receipt requires review'); }));
  }
  return result;
}

export function parseEcpayFormBody(raw: string): EcpayCallbackParams {
  const entries = [...new URLSearchParams(raw)];
  const params = Object.fromEntries(entries);
  return entries.length === Object.keys(params).length ? params : {};
}
