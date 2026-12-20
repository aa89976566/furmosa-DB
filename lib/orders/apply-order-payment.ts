import type { Prisma } from '@prisma/client';
import { guardLegacyOrderTx } from '@/lib/shopify/legacy-gate';
import { nextShipmentNumber } from './shipment-number';
import { LineShopDeliveryIncomplete, lineShopShipmentRepair, planLineShopFinancialEvent, planLineShopPaymentHandoff } from '@/lib/orders/line-shop-handoff';
import { appendFinancialEventTx, financialLedgerDualWriteEnabled } from '@/lib/finance/append-financial-event';

type PaymentEvidence =
  | { kind: 'hq'; userId: string; shipmentOnly?: boolean }
  | { kind: 'ecpay'; paymentId: string; merchantTradeNo: string; providerTradeNo: string; paidAt: Date };

/** Call only after HQ authorization or verified card confirmation, within the caller's transaction. */
export async function applyOrderPaymentTx(
  tx: Prisma.TransactionClient, orderId: string, next: string, actor: PaymentEvidence,
) {
  await guardLegacyOrderTx(tx, orderId);
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
  const order = await tx.order.findUnique({
    where: { id: orderId },
    include: {
      lineShopPayment: { select: { id: true, status: true, amount: true, providerTradeNo: true, paidAt: true } },
      customer: { select: { name: true, phone: true } },
      items: {
        select: {
          productId: true,
          productName: true,
          sku: true,
          quantity: true,
          weightGrams: true,
          variantKey: true,
          unit: true,
        },
      },
      shipments: { select: { status: true } },
    },
  });
  if (!order) throw new Error('訂單不存在');
  const shop = order.source === 'line' && order.externalStore === 'line-chat';
  const payment = order.lineShopPayment;
  const cardPaid = payment?.status === 'paid' && !!payment.providerTradeNo && !!payment.paidAt;
  const shipmentOnly = actor.kind === 'hq' && actor.shipmentOnly;
  if (shipmentOnly && shop && order.paymentStatus === 'paid' && order.shipments.some(s => s.status !== 'cancelled')) {
    return order;
  }
  if (shipmentOnly && (next !== 'paid' || lineShopShipmentRepair(order) !== 'ready')) {
    throw new Error('無法補建出貨單，請重新核對原訂單');
  }
  // A verified card notice may only settle the exact payment claimed in this transaction.
  if (actor.kind === 'ecpay' && (
    !shop || next !== 'paid' || payment?.id !== actor.paymentId || payment.status !== 'paid' ||
    payment.providerTradeNo !== actor.providerTradeNo || payment.amount !== order.total ||
    order.paymentStatus !== 'unpaid' || order.paidAt !== null
  )) throw new Error('LINE_SHOP_PAYMENT_ORDER_CONFLICT');

  if (shop && next === 'paid') {
    if (order.deletedAt || order.archivedAt || order.status === 'cancelled' || order.paymentStatus === 'refunded') {
      throw new Error('訂單已取消、退款或封存，無法核帳');
    }
    // A repeat confirmation must not move a packed or delivered order back to confirmed.
    if (order.paymentStatus === 'paid' && !shipmentOnly) return order;
    if (actor.kind === 'hq' && !shipmentOnly && payment && payment.status !== 'transfer') {
      throw new Error('此訂單未選擇人工轉帳，請先確認原付款狀態');
    }
    if (!Number.isSafeInteger(order.total) || order.total < 1 || (payment && payment.amount !== order.total)) {
      throw new Error('訂單付款金額不符，請先確認原訂單');
    }
  }

  const paymentConfirmedAt = actor.kind === 'hq' ? new Date() : actor.paidAt;
  let plan: ReturnType<typeof planLineShopPaymentHandoff>;
  try {
    plan = planLineShopPaymentHandoff(order, next, paymentConfirmedAt);
  } catch (error) {
    // Missing shipping data must never erase a verified receipt or invite another charge.
    if (actor.kind !== 'ecpay' || !(error instanceof LineShopDeliveryIncomplete)) throw error;
    plan = { orderData: { paymentStatus: 'paid', paidAt: paymentConfirmedAt }, shipment: null };
    await tx.statusAuditLog.create({ data: {
      entityType: 'line_shop_shipment', entityId: orderId, actorType: 'payment',
      newStatus: 'missing_details', metadataJson: JSON.stringify({ reason: error.message }),
    } });
  }
  const financialPlan = planLineShopFinancialEvent(order, next, paymentConfirmedAt);
  await tx.order.update({
    where: { id: orderId },
    data: {
      ...plan.orderData,
      ...(shop && next === 'paid' && order.shippingFee > 0 ? { shippingFeeType: 'prepaid' } : {}),
    },
  });
  if (financialPlan?.kind === 'payment_confirmed') {
    await appendFinancialEventTx(tx, {
      orderId: order.id,
      refillOrderId: null,
      merchantId: order.merchantId,
      sourceKind: 'line_shop',
      eventType: 'payment_confirmed',
      amountTwd: order.total,
      idempotencyKey: `line_shop:${order.id}:payment_confirmed`,
      occurredAt: financialPlan.occurredAt,
      actorType: actor.kind,
      actorId: actor.kind === 'hq' ? actor.userId : null,
      metadata: actor.kind === 'hq'
        ? { paymentMethod: 'manual_transfer' }
        : { paymentId: actor.paymentId, merchantTradeNo: actor.merchantTradeNo, providerTradeNo: actor.providerTradeNo },
    });
  }
  if (actor.kind === 'hq' && financialPlan?.kind === 'reversal' && financialLedgerDualWriteEnabled()) {
    const originalPaymentEvent = await tx.financialEvent.findUnique({
      where: { idempotencyKey: `line_shop:${order.id}:payment_confirmed` },
    });
    if (originalPaymentEvent) {
      await appendFinancialEventTx(tx, {
        orderId: order.id,
        refillOrderId: null,
        merchantId: order.merchantId,
        sourceKind: 'line_shop',
        eventType: 'reversal',
        amountTwd: -originalPaymentEvent.amountTwd,
        idempotencyKey: `line_shop:${order.id}:payment_refunded`,
        occurredAt: financialPlan.occurredAt,
        actorType: 'hq',
        actorId: actor.userId,
        metadata: { reason: 'payment_refunded' },
        reversesEventId: originalPaymentEvent.id,
      });
    }
  }
  if (plan.shipment) {
    const shipmentNumber = await nextShipmentNumber(tx);
    const { items, ...shipment } = plan.shipment;
    await tx.shipment.create({
      data: {
        ...shipment,
        notes: cardPaid ? 'LINE 對話購物｜信用卡已付款' : shipment.notes,
        shipmentNumber,
        orderId,
        items: { create: items },
      },
    });
    if (actor.kind === 'hq' && shipmentOnly) {
      await tx.statusAuditLog.create({ data: {
        entityType: 'line_shop_shipment', entityId: orderId, actorType: 'user',
        actorId: actor.userId, newStatus: 'recovered', metadataJson: JSON.stringify({ shipmentNumber }),
      } });
    }
  }
  return order;
}

/** Re-read payment fields under the same row lock as settlement before a general HQ edit. */
export async function guardLineShopOrderEditTx(
  tx: Prisma.TransactionClient, orderId: string,
  edit?: { source: string; paymentStatus: string; shippingFeeType: string; subtotal: number; discount: number },
) {
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
  const live = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      source: true, externalStore: true, paymentStatus: true, shippingFee: true, total: true,
      shippingFeeType: true, subtotal: true, discount: true, note: true,
    },
  });
  if (live.externalStore !== 'line-chat') return null;
  if (!edit || live.source !== 'line' || edit.source !== live.source || edit.paymentStatus !== live.paymentStatus ||
      edit.shippingFeeType !== live.shippingFeeType || edit.subtotal !== live.subtotal || edit.discount !== live.discount) {
    throw new Error('LINE 購物的來源與金額依原訂單保留。請在「付款與運費」核對付款。');
  }
  return live;
}
