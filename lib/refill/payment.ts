import { failedPreorderUnderReview, hasPaymentReview, orderReviewSelection } from '@/lib/refill/payment-review';
import { assertRefillStockAvailable, REFILL_DRAFT_WINDOW_MS } from '@/lib/refill/stock-holds';
import { Prisma } from '@prisma/client';
import { refillPaymentState } from '@/lib/refill/payment-state';
import { prisma } from '@/lib/prisma';
import { assertTransition } from '@/lib/refill/transitions';
import { RefillError } from '@/lib/refill/errors';
import { writeRefillAudit } from '@/lib/refill/audit';
import {
  REFILL_PRICES,
  REFILL_CHECKOUT_TRANSACTION,
  amountsForOrderType,
  type PaymentPurpose,
} from '@/lib/refill/constants';
import {
  buildEcpayAioCheckout,
  buildMerchantTradeNo,
} from '@/lib/payments/ecpay/create';
import { isEcpayCheckoutAllowed, isEcpayConfigured } from '@/lib/payments/ecpay/config';
import type { RefillOrderStatus } from '@/lib/refill/constants';
import { phoneTrial, priorCardTrialId, trialConflict, trialKey, trialPrefix } from '@/lib/refill/preview-card';
import { phoneSlotAvailable } from '@/lib/refill/preview-phone-stock';

export { isRefillPaymentAvailable } from '@/lib/refill/payment-availability';

export function assertRefillPaymentSnapshot(input: {
  orderType: string;
  deliveryMode: string;
  baseAmount: number;
  extraAmount: number;
  totalAmount: number;
  hasValidReservation: boolean;
}): void {
  if (!['first', 'exchange'].includes(input.orderType)) {
    throw new RefillError(
      '訂單金額已變更，請返回換罐頁重新建立訂單。',
      'REFILL_PRICE_CHANGED',
      409,
    );
  }
  const normalizedType = input.orderType as 'first' | 'exchange';
  const expected = amountsForOrderType(normalizedType);
  const amountSnapshotMatches =
    input.baseAmount === expected.baseAmount &&
    input.extraAmount === expected.extraAmount &&
    input.totalAmount === expected.totalAmount &&
    input.deliveryMode === normalizedType;

  if (!amountSnapshotMatches) {
    throw new RefillError(
      '訂單金額已變更，請返回換罐頁重新建立訂單。',
      'REFILL_PRICE_CHANGED',
      409,
    );
  }
  if (normalizedType === 'exchange' && !input.hasValidReservation) {
    throw new RefillError(
      '空罐資格已變更，請返回換罐頁重新確認。',
      'REFILL_JAR_RESERVATION_MISSING',
      409,
    );
  }
}

export async function initiateRefillPayment(input: {
  orderId: string;
  customerId: string;
  purpose?: PaymentPurpose;
}) {
  // Fail-closed：任何 Prisma 讀寫／pending／transaction 之前先拒絕未獲環境授權的 checkout。
  if (!isEcpayCheckoutAllowed()) {
    throw new RefillError(
      '付款功能目前無法使用，請稍後再試。',
      'EXTERNAL_EFFECTS_DISABLED',
      503,
    );
  }

  if (!isEcpayConfigured()) {
    throw new RefillError(
      '付款功能尚未設定完成，請稍後再試或聯繫匠寵。',
      'ECPAY_NOT_CONFIGURED',
      503,
    );
  }

  const purpose: PaymentPurpose = input.purpose ?? 'refill';
  // Serialize checkout with cancellation and settlement. Never hold the lock
  // over a gateway request. A new trade number requires a terminal old attempt.
  const { payment, checkout } = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM refill_orders WHERE id = ${input.orderId} AND customer_id = ${input.customerId} FOR UPDATE`,
    );
    const order = await tx.refillOrder.findUnique({
      where: { id: input.orderId },
      include: { ...orderReviewSelection, payments: { select: { purpose: true, status: true, amount: true, callbackPayload: true } } },
    });
    if (!order || order.customerId !== input.customerId) {
      throw new RefillError('找不到這筆換罐訂單。', 'ORDER_NOT_FOUND', 404);
    }
    if (hasPaymentReview(order)) {
      throw new RefillError('付款待核對，請勿重複付款。', 'PAYMENT_PENDING', 409);
    }
    const phone = phoneTrial();
    if (process.env.VERCEL_ENV === 'preview' && !phone &&
        order.idempotencyKey?.startsWith(trialPrefix + 'phone:')) throw trialConflict();
    if (process.env.VERCEL_ENV === 'preview' && process.env.ECPAY_PREVIEW_LIFF_ID) {
      const prior = priorCardTrialId();
      const eligible = order.status === 'draft' && order.orderType === 'first' && purpose === 'refill' &&
        (!prior || (order.id !== prior && order.idempotencyKey === trialKey(input.customerId, prior))) &&
        order.baseAmount === 129 && order.totalAmount === 129 && !order.payments.length &&
        Date.now() - order.createdAt.getTime() < REFILL_DRAFT_WINDOW_MS &&
        await tx.refillOrder.findFirst({
          where: {
            id: order.id, customerId: input.customerId,
            customer: { customerId: { in: (process.env.ECPAY_PREVIEW_TEST_MEMBERS ?? '').split(',').filter(Boolean) } },
            merchant: { name: '好好寵物美容' }, requestedFlavour: { name: '菜菜雞' },
          },
          select: { id: true },
        });
      if (!eligible) {
        throw new RefillError('這次測試僅開放新建的菜菜雞首罐。', 'PREVIEW_ORDER_SCOPE', 409);
      }
    }
    const state = refillPaymentState(order);
    if (state.alreadyPaid) {
      throw new RefillError('這筆款項已付清，請查看原訂單。', 'ALREADY_PAID', 409);
    }
    if (state.paymentPending) {
      throw new RefillError('正在確認付款，請查看原訂單，勿重複付款。', 'PAYMENT_PENDING', 409);
    }

    if (purpose === 'refill') {
      if (['paid_waiting_return', 'old_container_verified', 'completed'].includes(order.status)) {
        throw new RefillError('這筆換罐已經付款，不需要再付一次。', 'ALREADY_PAID', 409);
      }
      if (!['draft', 'payment_failed'].includes(order.status)) {
        throw new RefillError('這筆訂單目前不能付款。', 'INVALID_STATUS', 409);
      }

      if (await failedPreorderUnderReview(tx, order)) {
        throw new RefillError('這次預購有款項待核對，請先查看原單。', 'PAYMENT_PENDING', 409);
      }
      let hasValidReservation = order.orderType !== 'exchange';
      if (order.orderType === 'exchange') {
        if (order.oldContainerSerial) {
          const reservedJar = await tx.jarCode.findFirst({
            where: {
              lockedByRefillOrderId: order.id,
              redeemedByCustomerId: input.customerId,
              code: order.oldContainerSerial,
              returnedAt: null,
              status: { in: ['used', 'issued'] },
            },
            select: { id: true },
          });
          hasValidReservation = Boolean(reservedJar);
        }
      }
      assertRefillPaymentSnapshot({
        orderType: order.orderType,
        deliveryMode: order.deliveryMode,
        baseAmount: order.baseAmount,
        extraAmount: order.extraAmount,
        totalAmount: order.totalAmount,
        hasValidReservation,
      });
      // Reacquire an expired draft or a failed attempt under the same lock
      // as new orders. A top-up already has a paid jar, not a second unit.
      if (phone) {
        if (!order.requestedFlavourId || !await phoneSlotAvailable(tx, phone, {
          customerId: input.customerId, merchantId: order.merchantId, flavourId: order.requestedFlavourId,
        }, { draftId: order.id })) throw trialConflict();
      } else {
        await assertRefillStockAvailable(tx, order.merchantId, order.requestedFlavourId, order.id);
      }
    } else if (purpose !== 'extra_topup' || order.status !== 'awaiting_extra_payment') {
      throw new RefillError('這筆訂單目前不需要補差額。', 'INVALID_STATUS', 409);
    } else if (!state.canPay) {
      throw new RefillError('無法確認原本的續罐款項，請聯絡匠寵。', 'INVALID_TOPUP', 409);
    }

    const amount =
      purpose === 'extra_topup' ? REFILL_PRICES.extraTopup : order.baseAmount;

    const created = await tx.paymentOrder.create({
      data: {
        refillOrderId: order.id,
        purpose,
        provider: 'ecpay',
        merchantTradeNo: buildMerchantTradeNo(purpose === 'extra_topup' ? 'XT' : 'RF'),
        amount,
        status: 'pending',
      },
    });

    if (purpose === 'refill') {
      assertTransition(order.status as RefillOrderStatus, 'payment_pending');
      await tx.refillOrder.update({
        where: { id: order.id },
        data: { status: 'payment_pending' },
      });
    }

    await writeRefillAudit(tx, {
      refillOrderId: order.id,
      paymentOrderId: created.id,
      action: 'payment_initiated',
      actorType: 'customer',
      actorId: input.customerId,
      merchantId: order.merchantId,
      detail: { purpose, amount, merchantTradeNo: created.merchantTradeNo },
    });
    // A bad form configuration must roll back, not strand a pending order.
    const itemName =
      purpose === 'extra_topup'
        ? '換罐補差額（忘帶空罐）'
        : order.orderType === 'exchange'
          ? '換罐計畫 NT$99'
          : '首罐 NT$129';

    const checkout = buildEcpayAioCheckout({
      merchantTradeNo: created.merchantTradeNo,
      amount: created.amount,
      itemName,
      tradeDesc: `FurmosaRefill-${order.id.slice(0, 8)}`,
      customField1: order.id,
    });
    return { payment: created, checkout };
  }, REFILL_CHECKOUT_TRANSACTION);

  return {
    paymentOrderId: payment.id,
    merchantTradeNo: payment.merchantTradeNo,
    amount: payment.amount,
    checkout,
  };
}
