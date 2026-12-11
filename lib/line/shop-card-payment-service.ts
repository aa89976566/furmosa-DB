import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LineShopPayment, Prisma } from '@prisma/client';
import { AUTOMATION_JOB_TYPES } from '@/lib/automation/job-types';
import { safelyAttemptAutomationJob } from '@/lib/automation/line-jobs';
import { allowsExternalEffects } from '@/lib/external-effects';
import { appendFinancialEventTx } from '@/lib/finance/append-financial-event';
import { verifyLineShopCardPaymentNotice } from '@/lib/line/shop-card-payment';
import { getEcpayConfig } from '@/lib/payments/ecpay/config';
import { buildEcpayAioCheckout } from '@/lib/payments/ecpay/create';
import { prisma } from '@/lib/prisma';

const CARD_PAYMENT_LIFETIME = 30 * 60 * 1000;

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
      (process.env.LINE_SHOP_CARD_LINK_SECRET?.length ?? 0) < 32 || !paymentOrigin() ||
      !allowsExternalEffects({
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
  await db.lineShopPayment.create({ data: {
    orderId: order.id,
    lineUserId,
    merchantTradeNo: 'LS' + randomBytes(9).toString('hex').toUpperCase(),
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
  return prisma.lineShopPayment.findUnique({ where: { id }, include: { order: true } });
}

export async function startLineShopCardPayment(token: string) {
  const payment = await findLineShopPaymentByLink(token);
  if (!payment || !['ready', 'card_open'].includes(payment.status) || payment.expiresAt <= new Date() ||
      payment.order.paymentStatus !== 'unpaid' || payment.order.deletedAt || payment.order.archivedAt ||
      payment.order.status === 'cancelled' || payment.order.total !== payment.amount) return null;

  const form = buildEcpayAioCheckout({
    channel: 'line-shop', merchantTradeNo: payment.merchantTradeNo, amount: payment.amount,
    tradeDesc: 'FurmosaLINE', itemName: `匠寵 LINE 訂單 ${payment.order.orderNumber}`,
  });
  const result = await prisma.lineShopPayment.updateMany({
    where: { id: payment.id, status: { in: ['ready', 'card_open'] }, expiresAt: { gt: new Date() },
      order: { paymentStatus: 'unpaid', status: { not: 'cancelled' }, deletedAt: null, archivedAt: null, total: payment.amount },
    },
    data: { status: 'card_open' },
  });
  return result.count === 1 ? form : null;
}

export async function recordLineShopCardPayment(params: Record<string, string>) {
  const cfg = getEcpayConfig();
  const tradeNo = params.MerchantTradeNo ?? '';
  if (!/^LS[A-F0-9]{18}$/.test(tradeNo)) return '0|UnknownTrade';
  const payment = await prisma.lineShopPayment.findUnique({ where: { merchantTradeNo: tradeNo } });
  if (!payment) return '0|UnknownTrade';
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
    const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId } });
    const updated = await tx.order.updateMany({
      where: { id: order.id, externalStore: 'line-chat', paymentStatus: 'unpaid',
        archivedAt: null, deletedAt: null, status: { not: 'cancelled' }, total: payment.amount,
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
