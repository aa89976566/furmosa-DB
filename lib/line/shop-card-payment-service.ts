import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LineShopPayment, Prisma } from '@prisma/client';
import { AUTOMATION_JOB_TYPES } from '@/lib/automation/job-types';
import { safelyAttemptAutomationJob } from '@/lib/automation/line-jobs';
import { allowsExternalEffects } from '@/lib/external-effects';
import { appendFinancialEventTx } from '@/lib/finance/append-financial-event';
import { classifyLineShopPaymentReturn, verifyLineShopCardPaymentNotice, type LineShopPaymentReturnState } from '@/lib/line/shop-card-payment';
import { verifyCheckMacValue } from '@/lib/payments/ecpay/check-mac';
import { getEcpayConfig, isLineShopEcpaySandbox, isLineShopEcpaySandboxRequested, isLineShopSandboxOrder } from '@/lib/payments/ecpay/config';
import { buildEcpayAioCheckout } from '@/lib/payments/ecpay/create';
import { isLineShopTradeClosedUnpaid } from '@/lib/payments/ecpay/query-line-shop-trade';
import { prisma } from '@/lib/prisma';

const CARD_PAYMENT_LIFETIME = 30 * 60 * 1000;
const TRADE_STATUS_CHECK_INTERVAL = 10 * 60 * 1000;

function newMerchantTradeNo() {
  return 'LS' + randomBytes(9).toString('hex').toUpperCase();
}

function paymentOrigin() {
  const app = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (!app) return;
  try {
    const url = new URL(app);
    if (url.protocol === 'https:') return url.origin;
  } catch {
    return;
  }
}

export function acceptsLineShopCardPayments() {
  if (process.env.LINE_SHOP_CARD_PAYMENTS_ENABLED !== 'true' ||
      (process.env.LINE_SHOP_CARD_LINK_SECRET?.length ?? 0) < 32 || !paymentOrigin()) return false;
  if (isLineShopEcpaySandbox()) return true;
  if (isLineShopEcpaySandboxRequested()) return false;
  if (!allowsExternalEffects({
        APP_ENV: process.env.APP_ENV,
        EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE,
      })) return false;
  try {
    const { paymentUrl, returnUrl, orderResultUrl } = getEcpayConfig();
    const origin = paymentOrigin();
    return new URL(paymentUrl).origin === 'https://payment.ecpay.com.tw'
      && new URL(returnUrl).origin === origin && new URL(orderResultUrl).origin === origin;
  } catch {
    return false;
  }
}

export async function registerLineShopPayment(
  db: Prisma.TransactionClient, order: { id: string; total: number }, lineUserId: string,
) {
  if (!acceptsLineShopCardPayments() || !Number.isSafeInteger(order.total) || order.total < 1) return;
  if (isLineShopEcpaySandbox()) {
    const fixture = await db.order.findUnique({ where: { id: order.id }, select: { orderNumber: true, externalStore: true } });
    if (!fixture || !isLineShopSandboxOrder(fixture, lineUserId)) return;
  }
  await db.lineShopPayment.create({ data: {
    orderId: order.id,
    lineUserId,
    merchantTradeNo: newMerchantTradeNo(),
    amount: order.total,
    expiresAt: new Date(Date.now() + CARD_PAYMENT_LIFETIME),
  } });
}

function linkSignature(id: string) {
  const secret = process.env.LINE_SHOP_CARD_LINK_SECRET;
  if (!secret || secret.length < 32) return;
  return createHmac('sha256', secret).update(`line-shop-card:${id}`).digest('hex');
}

export function lineShopPaymentUrl(payment: LineShopPayment) {
  const signature = linkSignature(payment.id);
  const origin = paymentOrigin();
  if (!signature || !origin) return;
  const url = new URL('/api/payments/ecpay/line-shop/start', origin);
  url.searchParams.set('token', `${payment.id}.${signature}`);
  url.searchParams.set('go', '1');
  return url.href;
}

export async function findLineShopPaymentByLink(token: string) {
  if (!acceptsLineShopCardPayments()) return null;
  const match = /^([a-z0-9]{20,40})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return null;
  const [, id, given] = match;
  const signature = linkSignature(id);
  if (!signature || !timingSafeEqual(Buffer.from(given), Buffer.from(signature))) return null;
  const payment = await prisma.lineShopPayment.findUnique({ where: { id }, include: { order: true } });
  if (payment && isLineShopEcpaySandbox() && !isLineShopSandboxOrder(payment.order, payment.lineUserId)) return null;
  return payment;
}

export async function startLineShopCardPayment(token: string) {
  const payment = await findLineShopPaymentByLink(token);
  if (!payment || payment.expiresAt <= new Date()) return null;
  if (payment.status === 'paid' && payment.order.paymentStatus === 'paid') return { kind: 'paid' as const };
  if (!['ready', 'card_open'].includes(payment.status) ||
      payment.order.paymentStatus !== 'unpaid' || payment.order.deletedAt || payment.order.archivedAt ||
      payment.order.status === 'cancelled' || payment.order.total !== payment.amount) return null;

  let closedAttemptId: string | undefined;
  if (payment.status === 'card_open') {
    const previous = await prisma.lineShopPaymentAttempt.findFirst({
      where: { paymentId: payment.id, status: 'opened' },
      orderBy: { createdAt: 'desc' },
    }) ?? await prisma.lineShopPaymentAttempt.upsert({
      // Older checkout links only stored their trade number on the payment.
      where: { merchantTradeNo: payment.merchantTradeNo },
      create: { paymentId: payment.id, merchantTradeNo: payment.merchantTradeNo, createdAt: payment.updatedAt },
      update: {},
    });
    const now = new Date();
    const before = new Date(now.getTime() - TRADE_STATUS_CHECK_INTERVAL);
    const claimed = await prisma.lineShopPaymentAttempt.updateMany({
      where: {
        id: previous.id, status: 'opened', createdAt: { lte: before },
        OR: [{ checkedAt: null }, { checkedAt: { lte: before } }],
        payment: { status: 'card_open', expiresAt: { gt: now } },
      },
      data: { checkedAt: now },
    });
    if (claimed.count !== 1 || !await isLineShopTradeClosedUnpaid(previous.merchantTradeNo, payment.amount)) {
      return { kind: 'pending' as const };
    }
    closedAttemptId = previous.id;
  }

  const form = await prisma.$transaction(async tx => {
    const claimed = await tx.lineShopPayment.updateMany({
      where: {
        id: payment.id, status: payment.status, expiresAt: { gt: new Date() },
        order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null, total: payment.amount,
          ...(isLineShopEcpaySandbox() ? { orderNumber: payment.order.orderNumber, externalStore: 'line-chat' } : {}) },
      },
      data: { status: 'card_open' },
    });
    if (claimed.count !== 1) return null;
    if (closedAttemptId) {
      const closed = await tx.lineShopPaymentAttempt.updateMany({
        where: { id: closedAttemptId, paymentId: payment.id, status: 'opened' },
        data: { status: 'closed_unpaid' },
      });
      if (closed.count !== 1) return null;
    }
    const merchantTradeNo = closedAttemptId ? newMerchantTradeNo() : payment.merchantTradeNo;
    await tx.lineShopPaymentAttempt.create({ data: { paymentId: payment.id, merchantTradeNo } });
    return buildEcpayAioCheckout({
      channel: 'line-shop', merchantTradeNo, amount: payment.amount,
      tradeDesc: 'FurmosaLINE', itemName: `匠寵 LINE 訂單 ${payment.order.orderNumber}`,
    });
  });
  return form ? { kind: 'checkout' as const, form } : { kind: 'pending' as const };
}

export async function recordLineShopCardPayment(params: Record<string, string>) {
  const sandbox = isLineShopEcpaySandbox();
  if (!sandbox && (isLineShopEcpaySandboxRequested() || !allowsExternalEffects({ APP_ENV: process.env.APP_ENV, EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE }))) return '0|Disabled';
  const cfg = getEcpayConfig();
  const tradeNo = params.MerchantTradeNo ?? '';
  if (!/^LS[A-F0-9]{18}$/.test(tradeNo)) return '0|UnknownTrade';
  if (sandbox && (params.MerchantID !== cfg.merchantId || !verifyCheckMacValue(params, cfg.hashKey, cfg.hashIV))) return '0|InvalidPayment';
  const attempt = await prisma.lineShopPaymentAttempt.findUnique({
    where: { merchantTradeNo: tradeNo }, include: { payment: true },
  });
  const payment = attempt?.payment ?? await prisma.lineShopPayment.findUnique({ where: { merchantTradeNo: tradeNo } });
  if (!payment) return '0|UnknownTrade';
  if (sandbox) {
    const fixture = await prisma.order.findUnique({ where: { id: payment.orderId }, select: { orderNumber: true, externalStore: true } });
    if (!fixture || !isLineShopSandboxOrder(fixture, payment.lineUserId)) return '0|UnknownTrade';
  }
  const verified = verifyLineShopCardPaymentNotice(params, {
    merchantId: cfg.merchantId, merchantTradeNo: tradeNo, amount: payment.amount,
    hashKey: cfg.hashKey, hashIV: cfg.hashIV,
  });
  if (verified === 'not_paid' || verified === 'simulation') return '1|OK';
  if (verified !== 'paid') return '0|InvalidPayment';

  const outcome = await prisma.$transaction(async tx => {
    const now = new Date();
    const claimed = await tx.lineShopPayment.updateMany({
      where: { id: payment.id, status: 'card_open' },
      data: { status: 'paid', providerTradeNo: params.TradeNo, paidAt: now },
    });
    if (claimed.count !== 1) {
      const current = await tx.lineShopPayment.findUnique({ where: { id: payment.id } });
      if (current?.status === 'paid' && current.providerTradeNo === params.TradeNo) return { ack: '1|OK' };
      return { ack: '0|PaymentConflict' };
    }
    if (attempt) {
      await tx.lineShopPaymentAttempt.update({ where: { id: attempt.id }, data: { status: 'paid' } });
    }
    const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
    if (sandbox && !isLineShopSandboxOrder(order, payment.lineUserId)) throw new Error('LINE_SHOP_SANDBOX_FIXTURE_CONFLICT');
    const updated = await tx.order.updateMany({
      where: { id: order.id, externalStore: 'line-chat', paymentStatus: 'unpaid',
        archivedAt: null, deletedAt: null, status: { not: 'cancelled' }, total: payment.amount,
        ...(sandbox ? { orderNumber: order.orderNumber } : {}),
      },
      data: { paymentStatus: 'paid', paidAt: now, ...(order.shippingFee > 0 ? { shippingFeeType: 'prepaid' } : {}) },
    });
    if (updated.count !== 1) throw new Error('LINE_SHOP_PAYMENT_ORDER_CONFLICT');
    await appendFinancialEventTx(tx, {
      orderId: order.id,
      refillOrderId: null,
      merchantId: order.merchantId,
      sourceKind: 'line_shop',
      eventType: 'payment_confirmed',
      amountTwd: payment.amount,
      idempotencyKey: `line_shop:${order.id}:payment_confirmed`,
      occurredAt: now,
      actorType: 'ecpay',
      actorId: null,
      metadata: { paymentId: payment.id, merchantTradeNo: tradeNo, providerTradeNo: params.TradeNo },
    });
    const job = await tx.automationJob.create({
      data: {
        jobKey: `line:shop-paid:${order.id}`, type: AUTOMATION_JOB_TYPES.lineShopPaidLine,
        entityType: 'order', entityId: order.id,
        payload: { lineUserId: payment.lineUserId, orderNumber: order.orderNumber, amount: payment.amount },
      },
    });
    return { ack: '1|OK', jobId: job.id };
  });
  if (outcome.jobId) await safelyAttemptAutomationJob(outcome.jobId);
  return outcome.ack;
}


/** Read-only view for OrderResultURL; only ReturnURL may record a payment. */
export async function readLineShopCardPaymentReturn(params: Record<string, string>): Promise<LineShopPaymentReturnState> {
  const sandbox = isLineShopEcpaySandbox();
  if (!sandbox && (isLineShopEcpaySandboxRequested() || !allowsExternalEffects({ APP_ENV: process.env.APP_ENV, EXTERNAL_EFFECTS_MODE: process.env.EXTERNAL_EFFECTS_MODE }))) return 'pending';
  const tradeNo = params.MerchantTradeNo ?? '';
  if (!/^LS[A-F0-9]{18}$/.test(tradeNo) || params.RtnCode !== '1' || params.SimulatePaid !== '0') return 'pending';
  const cfg = getEcpayConfig();
  if (new URL(cfg.paymentUrl).origin !== (sandbox ? 'https://payment-stage.ecpay.com.tw' : 'https://payment.ecpay.com.tw') ||
      params.MerchantID !== cfg.merchantId || !verifyCheckMacValue(params, cfg.hashKey, cfg.hashIV)) return 'pending';
  // Retrieve only the payment and order fields needed to compare states, never customer data.
  const select = {
    amount: true, status: true, providerTradeNo: true, paidAt: true, lineUserId: true,
    order: { select: { orderNumber: true, paymentStatus: true, paidAt: true, status: true, total: true,
      externalStore: true, deletedAt: true, archivedAt: true } },
  } as const;
  const attempt = await prisma.lineShopPaymentAttempt.findUnique({
    where: { merchantTradeNo: tradeNo }, select: { status: true, payment: { select } },
  });
  const payment = attempt?.payment ?? await prisma.lineShopPayment.findUnique({
    where: { merchantTradeNo: tradeNo }, select,
  });
  if (!payment || (sandbox && !isLineShopSandboxOrder(payment.order, payment.lineUserId))) return 'pending';
  const verified = verifyLineShopCardPaymentNotice(params, {
    merchantId: cfg.merchantId, merchantTradeNo: tradeNo, amount: payment.amount,
    hashKey: cfg.hashKey, hashIV: cfg.hashIV,
  });
  return classifyLineShopPaymentReturn(verified, {
    paymentStatus: payment.status, providerTradeNo: payment.providerTradeNo, paymentPaidAt: payment.paidAt,
    orderPaymentStatus: payment.order.paymentStatus, orderPaidAt: payment.order.paidAt,
    orderStatus: payment.order.status, orderTotal: payment.order.total, paymentAmount: payment.amount,
    orderExternalStore: payment.order.externalStore, deletedAt: payment.order.deletedAt,
    archivedAt: payment.order.archivedAt, receivedTradeNo: params.TradeNo ?? '',
    attemptStatus: attempt?.status ?? null,
  });
}
