'use server';

import { prisma } from '@/lib/prisma';
import { parseOrderFormData } from '@/lib/orders/parse-order-form';
import { isOrderEditable } from '@/lib/orders/build-edit-initial';
import {
  orderTotalFromAmounts,
  resolveOrderShipping,
  shipmentCarrierFromOrder,
  SHIPPING_FEE_TYPES,
} from '@/lib/shipping-policy';
import {
  buildShipmentUpdateFromOrderStatus,
  fulfillmentStatusFromOrderStatus,
} from '@/lib/shipment-order-sync';
import { revalidatePath } from 'next/cache';
import { sendNewOrderPush } from '@/lib/web-push';
import {
  applyJarExchangeConsignmentPricing,
} from '@/lib/jar-exchange/revenue';
import {
  searchCustomersForOrderForm,
  searchProductsForOrderForm,
  type OrderFormProductScope,
} from '@/lib/order-form-search';
import { CACHE_TAGS } from '@/lib/cache-tags';
import { bustCacheTags } from '@/lib/runtime-cache';
import { getCurrentUser } from '@/lib/auth';
import { safeOrderEditReturnTo, withOrderSavedNotice } from '@/lib/orders/order-edit-return';
import { guardLegacyOrderTx } from '@/lib/shopify/legacy-gate';
import { nextSourceOrderNumber, SOURCE_ORDER_PREFIX } from '@/lib/orders/source-order-number';
import type { Prisma } from '@prisma/client';
import { isOrderCancellationReasonCode, orderCancellationReasonLabel } from '@/lib/orders/cancellation-reasons';
import { isLambwolfPreorderSku, planLineShopFinancialEvent, planLineShopPaymentHandoff, planLineShopPreorderRelease } from '@/lib/orders/line-shop-handoff';
import { appendFinancialEventTx, financialLedgerDualWriteEnabled } from '@/lib/finance/append-financial-event';

const pad = (n: number, width = 3) => String(n).padStart(width, '0');

function ymd(d = new Date()) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function nextOrderNumber(tx: Prisma.TransactionClient) {
  const prefix = `ORD-${ymd()}-`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-number-v2:${prefix}`}))`;
  const last = await tx.order.findFirst({
    where: { orderNumber: { startsWith: prefix } },
    orderBy: { orderNumber: 'desc' },
    select: { orderNumber: true },
  });
  const seq = last ? Number(last.orderNumber.slice(prefix.length)) + 1 : 1;
  return `${prefix}${pad(seq, 3)}`;
}

async function nextLineOrderNumber(tx: Prisma.TransactionClient) {
  const prefix = SOURCE_ORDER_PREFIX.line;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order-number:${prefix}`}))`;
  const last = await tx.order.findFirst({
    where: { orderNumber: { startsWith: prefix } },
    orderBy: { createdAt: 'desc' },
    select: { orderNumber: true },
  });
  return nextSourceOrderNumber(prefix, last?.orderNumber);
}

async function nextShipmentNumber(tx: Prisma.TransactionClient) {
  const prefix = `SHP-${ymd()}-`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`shipment-number-v2:${prefix}`}))`;
  const last = await tx.shipment.findFirst({
    where: { shipmentNumber: { startsWith: prefix } },
    orderBy: { shipmentNumber: 'desc' },
    select: { shipmentNumber: true },
  });
  const seq = last ? Number(last.shipmentNumber.slice(prefix.length)) + 1 : 1;
  return `${prefix}${pad(seq, 4)}`;
}

const VALID_SHIPPING_FEE_TYPES = SHIPPING_FEE_TYPES;
const VALID_PAYMENT_STATUSES = ['unpaid', 'partial', 'paid', 'cod', 'refunded'] as const;

const VALID_ORDER_STATUSES = [
  'draft',
  'confirmed',
  'packed',
  'shipped',
  'delivered',
  'completed',
  'cancelled',
] as const;

async function revalidateOrderPaths(
  orderId: string,
  merchantId?: string | null,
  customerId?: string | null,
) {
  revalidatePath('/orders');
  revalidatePath(`/orders/${orderId}`);
  revalidatePath(`/orders/${orderId}/edit`);
  revalidatePath('/reviews');
  revalidatePath('/shipments');
  revalidatePath('/dashboard');
  if (merchantId) revalidatePath(`/merchants/${merchantId}`);
  if (customerId) revalidatePath(`/customers/${customerId}`);
  await bustCacheTags(
    CACHE_TAGS.dashboard,
    CACHE_TAGS.orderHubTotals,
    CACHE_TAGS.shipmentQueueCounts,
    CACHE_TAGS.merchantsPortfolio,
  );
}

export type CreateOrderResult =
  | { ok: true; orderId: string }
  | { ok: false; message: string };

export async function createOrder(formData: FormData): Promise<CreateOrderResult> {
  let created: {
    id: string;
    orderNumber: string;
    total: number;
    source: string;
    merchantId: string | null;
    customerId: string | null;
  };

  try {
    const rawPayload = await parseOrderFormData(formData, { catalogPricing: true });
    const payload = applyJarExchangeConsignmentPricing(rawPayload);
    const isMerchantRestock = rawPayload.orderType === 'merchant' && !payload.customerId;
    const hasCommercialOverride = payload.items.some(
      (item) => item.commercialRuleSource === 'order_override',
    );
    const actor = hasCommercialOverride ? await getCurrentUser() : null;
    if (hasCommercialOverride && !actor) throw new Error('請先登入 HQ 才能調整本單條件');

    created = await prisma.$transaction(async (tx) => {
      const orderNumber = payload.source === 'line'
        ? await nextLineOrderNumber(tx)
        : await nextOrderNumber(tx);
      const shipmentNumber = await nextShipmentNumber(tx);
    const order = await tx.order.create({
      data: {
        orderNumber,
        source: payload.source,
        status: 'confirmed',
        paymentStatus: payload.paymentStatus,
        shippingFeeType: payload.shippingFeeType,
        fulfillmentStatus: 'pending',
        customerId: payload.customerId,
        merchantId: payload.merchantId,
        merchantOrderMode: payload.merchantOrderMode,
        subtotal: payload.subtotal,
        discount: payload.discount,
        shippingFee: payload.shippingFee,
        companyShippingCost: payload.companyShippingCost,
        giftCost: payload.giftCost,
        total: payload.total,
        shippingMethod: payload.shippingMethod,
        shippingAddress: payload.shippingAddress,
        cvsBrand: payload.cvsBrand,
        cvsStoreId: payload.cvsStoreId,
        cvsStoreName: payload.cvsStoreName,
        note: payload.note,
        orderedAt: new Date(),
        items: {
          create: payload.items.map((it) => ({
            productId: it.productId,
            productName: it.productName,
            sku: it.sku,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            subtotal: it.lineSubtotal,
            isGift: it.isGift,
            unitCost: it.isGift ? it.unitCost : null,
            weightGrams: it.weightGrams,
            variantKey: it.tierId || null,
            unit: it.unit,
            businessTierSnapshot: it.businessTierSnapshot,
            commercialTermsVersionSnapshot: it.commercialTermsVersionSnapshot,
            commercialRuleSource: it.commercialRuleSource,
            defaultCommercialMode: it.defaultCommercialMode,
            defaultCommercialValue: it.defaultCommercialValue,
            appliedCommercialMode: it.appliedCommercialMode,
            appliedCommercialValue: it.appliedCommercialValue,
            commercialOverrideReason: it.commercialOverrideReason,
            commercialOverrideById: it.commercialOverrideReason ? actor!.userId : null,
            commercialOverrideAt: it.commercialOverrideAt,
            supplierVendorIdSnapshot: it.supplierVendorIdSnapshot,
            supplierFurmosaShareBpsSnapshot: it.supplierFurmosaShareBpsSnapshot,
          })),
        },
      },
      include: { items: true },
    });

    await tx.shipment.create({
      data: {
        shipmentNumber,
        type: isMerchantRestock ? 'merchant_restock' : 'customer_order',
        status: 'pending',
        merchantId: payload.merchantId,
        customerId: payload.customerId,
        orderId: order.id,
        recipientName: payload.recipientName,
        recipientPhone: payload.recipientPhone ?? payload.customer?.phone ?? null,
        recipientAddress: payload.shipmentRecipientAddress,
        carrier: payload.shipmentCarrier,
        notes: payload.shipmentNotes,
        items: {
          create: order.items.map((it) => ({
            productId: it.productId,
            productName: it.productName,
            sku: it.sku,
            quantity: it.quantity,
            weightGrams: it.weightGrams,
            variantKey: it.variantKey,
            unit: it.unit,
          })),
        },
      },
    });

      return order;
    }, { maxWait: 10_000, timeout: 30_000 });
  } catch (error) {
    console.error('[orders/create] 建立訂單交易失敗', error);
    const safeInputMessage = error instanceof Error && /^(此商品|本單調整|調整本單|換罐計畫|請填寫|自訂克數|「.+」贈品|贈品必須)/.test(error.message)
      ? error.message
      : null;
    return {
      ok: false,
      message:
        safeInputMessage ??
        '訂單未建立。請確認資料後重試；若仍失敗，請聯絡系統管理員。',
    };
  }

  try {
    await revalidateOrderPaths(created.id, created.merchantId, created.customerId);
  } catch (error) {
    // 訂單已成功提交，不應因快取更新失敗讓使用者誤以為需要重複送出。
    console.error('[orders/create] 訂單已建立，但畫面快取更新失敗', error);
  }
  void sendNewOrderPush({
    id: created.id,
    orderNumber: created.orderNumber,
    total: Number(created.total),
    source: created.source,
  });
  return { ok: true, orderId: created.id };
}

export type UpdateOrderResult =
  | { ok: true; href: string }
  | { ok: false; message: string };

function orderActionMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message.trim() : '';
  if (message && /[\u4e00-\u9fff]/.test(message) && !/prisma|invocation/i.test(message)) return message;
  return fallback;
}

export async function updateOrder(formData: FormData): Promise<UpdateOrderResult> {
  try {
  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!orderId) throw new Error('缺少訂單');
  await assertLegacyOrderActionAllowed(orderId);

  const existing = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      fulfillmentStatus: true,
      shippedAt: true,
      subscriptionId: true,
      omsStatus: true,
      merchantId: true,
      customerId: true,
      shipments: { select: { status: true } },
      items: {
        select: {
          productId: true,
          variantKey: true,
          businessTierSnapshot: true,
          commercialTermsVersionSnapshot: true,
          commercialRuleSource: true,
          defaultCommercialMode: true,
          defaultCommercialValue: true,
          appliedCommercialMode: true,
          appliedCommercialValue: true,
          commercialOverrideReason: true,
          commercialOverrideById: true,
          commercialOverrideAt: true,
          supplierVendorIdSnapshot: true,
          supplierFurmosaShareBpsSnapshot: true,
        },
      },
    },
  });
  if (!existing) throw new Error('訂單不存在');

  const editable = isOrderEditable(existing);
  if (!editable.ok) throw new Error(editable.reason);

  const rawPayload = await parseOrderFormData(formData, {
    extendedPayment: true,
    enforceMerchantCommercialAccess: false,
    enforceMerchantCommercialTerms: false,
  });
  const payload = applyJarExchangeConsignmentPricing(rawPayload);
  const isMerchantRestock = rawPayload.orderType === 'merchant' && !payload.customerId;
  const hasCommercialOverride = payload.items.some(
    (item) => item.commercialRuleSource === 'order_override',
  );
  const actor = hasCommercialOverride ? await getCurrentUser() : null;
  if (hasCommercialOverride && !actor) throw new Error('請先登入 HQ 才能調整本單條件');
  const existingCommercialSnapshots = new Map(
    existing.items.map((item) => [`${item.productId}:${item.variantKey ?? ''}`, item]),
  );

  await prisma.$transaction(async (tx) => {
    await guardLegacyOrderTx(tx, orderId);
    await tx.orderItem.deleteMany({ where: { orderId } });

    const order = await tx.order.update({
      where: { id: orderId },
      data: {
        source: payload.source,
        paymentStatus: payload.paymentStatus,
        shippingFeeType: payload.shippingFeeType,
        customerId: payload.customerId,
        merchantId: payload.merchantId,
        merchantOrderMode: payload.merchantOrderMode,
        subtotal: payload.subtotal,
        discount: payload.discount,
        shippingFee: payload.shippingFee,
        companyShippingCost: payload.companyShippingCost,
        giftCost: payload.giftCost,
        total: payload.total,
        shippingMethod: payload.shippingMethod,
        shippingAddress: payload.shippingAddress,
        cvsBrand: payload.cvsBrand,
        cvsStoreId: payload.cvsStoreId,
        cvsStoreName: payload.cvsStoreName,
        note: payload.note,
        items: {
          create: payload.items.map((it) => {
            const previous = existingCommercialSnapshots.get(
              `${it.productId}:${it.tierId || ''}`,
            );
            return {
              productId: it.productId,
              productName: it.productName,
              sku: it.sku,
              quantity: it.quantity,
              unitPrice: it.unitPrice,
              subtotal: it.lineSubtotal,
              isGift: it.isGift,
              unitCost: it.isGift ? it.unitCost : null,
              weightGrams: it.weightGrams,
              variantKey: it.tierId || null,
              unit: it.unit,
              businessTierSnapshot: previous?.businessTierSnapshot ?? it.businessTierSnapshot,
              commercialTermsVersionSnapshot:
                previous?.commercialTermsVersionSnapshot ?? it.commercialTermsVersionSnapshot,
              commercialRuleSource: previous?.commercialRuleSource ?? it.commercialRuleSource,
              defaultCommercialMode: previous?.defaultCommercialMode ?? it.defaultCommercialMode,
              defaultCommercialValue: previous?.defaultCommercialValue ?? it.defaultCommercialValue,
              appliedCommercialMode: previous?.appliedCommercialMode ?? it.appliedCommercialMode,
              appliedCommercialValue: previous?.appliedCommercialValue ?? it.appliedCommercialValue,
              commercialOverrideReason:
                previous?.commercialOverrideReason ?? it.commercialOverrideReason,
              commercialOverrideById:
                previous?.commercialOverrideById ??
                (it.commercialOverrideReason ? actor!.userId : null),
              commercialOverrideAt: previous?.commercialOverrideAt ?? it.commercialOverrideAt,
              supplierVendorIdSnapshot:
                previous?.supplierVendorIdSnapshot ?? it.supplierVendorIdSnapshot,
              supplierFurmosaShareBpsSnapshot:
                previous?.supplierFurmosaShareBpsSnapshot ??
                it.supplierFurmosaShareBpsSnapshot,
            };
          }),
        },
      },
      include: { items: true },
    });

    const shipments = await tx.shipment.findMany({
      where: { orderId },
      select: { id: true },
    });

    for (const shipment of shipments) {
      await tx.shipmentItem.deleteMany({ where: { shipmentId: shipment.id } });
      await tx.shipment.update({
        where: { id: shipment.id },
        data: {
          type: isMerchantRestock ? 'merchant_restock' : 'customer_order',
          merchantId: payload.merchantId,
          customerId: payload.customerId,
          recipientName: payload.recipientName,
          recipientPhone: payload.recipientPhone ?? payload.customer?.phone ?? null,
          recipientAddress: payload.shipmentRecipientAddress,
          carrier: payload.shipmentCarrier,
          notes: payload.shipmentNotes,
          items: {
            create: order.items.map((it) => ({
              productId: it.productId,
              productName: it.productName,
              sku: it.sku,
              quantity: it.quantity,
              weightGrams: it.weightGrams,
            variantKey: it.variantKey,
              unit: it.unit,
            })),
          },
        },
      });
    }
  }, { maxWait: 10_000, timeout: 30_000 });

  await revalidateOrderPaths(orderId, payload.merchantId, payload.customerId);
  const returnTo = safeOrderEditReturnTo(String(formData.get('returnTo') ?? ''));
  return { ok: true, href: withOrderSavedNotice(returnTo ?? `/orders/${orderId}`) };
  } catch (error) {
    console.error('[orders/update] 更新訂單失敗', error);
    return { ok: false, message: orderActionMessage(error, '儲存訂單失敗，請稍後重試。') };
  }
}

export async function updateOrderStatus(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '');
  const next = String(formData.get('status') ?? '');
  if (!orderId) throw new Error('缺少訂單');
  await assertLegacyOrderActionAllowed(orderId);
  if (!(VALID_ORDER_STATUSES as readonly string[]).includes(next)) {
    throw new Error('訂單狀態錯誤');
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      shippedAt: true,
      completedAt: true,
      shipments: {
        where: { status: { not: 'cancelled' } },
        select: { id: true },
        take: 1,
      },
    },
  });
  if (!order) throw new Error('訂單不存在');
  if (order.shipments.length > 0 && ['shipped', 'delivered', 'completed'].includes(next)) {
    throw new Error('此訂單已有出貨單，請到出貨隊列更新物流狀態');
  }

  const data: {
    status: string;
    fulfillmentStatus: string;
    shippedAt?: Date | null;
    completedAt?: Date | null;
  } = {
    status: next,
    fulfillmentStatus: fulfillmentStatusFromOrderStatus(next),
  };
  if (['shipped', 'delivered', 'completed'].includes(next) && !order.shippedAt) {
    data.shippedAt = new Date();
  }
  if (next === 'completed') {
    if (!order.completedAt) data.completedAt = new Date();
  } else {
    data.completedAt = null;
  }

  const shipmentUpdate = buildShipmentUpdateFromOrderStatus(next);

  await prisma.$transaction(async (tx) => {
    await guardLegacyOrderTx(tx, orderId);
    await tx.order.update({ where: { id: orderId }, data });

    if (shipmentUpdate) {
      await tx.shipment.updateMany({
        where: {
          orderId,
          type: 'customer_order',
          status: { not: 'cancelled' },
        },
        data: shipmentUpdate,
      });
    }
  });

  await revalidateOrderPaths(orderId);
}

export async function saveOrderCancellationNote(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '').trim();
  const reasonCode = String(formData.get('reasonCode') ?? '').trim();
  const note = String(formData.get('note') ?? '').trim();
  if (!orderId) throw new Error('缺少訂單');
  if (!isOrderCancellationReasonCode(reasonCode)) throw new Error('請選擇取消原因');
  if (reasonCode === 'other' && !note) throw new Error('選擇其他時，請填寫原因');
  if (note.length > 1000) throw new Error('備註不可超過 1000 字');

  const actor = await getCurrentUser();
  if (!actor) throw new Error('請先登入 HQ');
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true } });
  if (!order) throw new Error('訂單不存在');
  if (order.status !== 'cancelled') throw new Error('只有已取消訂單可以新增取消紀錄');

  await prisma.statusAuditLog.create({
    data: {
      entityType: 'order_cancellation_note',
      entityId: orderId,
      previousStatus: 'cancelled',
      newStatus: 'cancelled',
      actorType: 'user',
      actorId: actor.userId,
      metadataJson: JSON.stringify({
        reasonCode,
        reasonLabel: orderCancellationReasonLabel(reasonCode),
        note,
        actorName: actor.name,
        actorEmail: actor.email,
      }),
    },
  });
  await revalidateOrderPaths(orderId);
}

export async function updateOrderPaymentStatus(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '');
  const next = String(formData.get('paymentStatus') ?? '');
  if (!orderId) throw new Error('缺少訂單');
  const actor = await assertLegacyOrderActionAllowed(orderId);
  if (!(VALID_PAYMENT_STATUSES as readonly string[]).includes(next)) {
    throw new Error('付款狀態錯誤');
  }
  await prisma.$transaction(async tx => {
    await guardLegacyOrderTx(tx, orderId);
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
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
    const paymentConfirmedAt = new Date();
    const plan = planLineShopPaymentHandoff(order, next, paymentConfirmedAt);
    const financialPlan = planLineShopFinancialEvent(order, next, paymentConfirmedAt);
    await tx.order.update({ where: { id: orderId }, data: plan.orderData });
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
        actorType: 'hq',
        actorId: actor.userId,
        metadata: { paymentMethod: 'manual_transfer' },
      });
    }
    if (financialPlan?.kind === 'reversal' && financialLedgerDualWriteEnabled()) {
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
          shipmentNumber,
          orderId,
          items: { create: items },
        },
      });
    }
  }, { maxWait: 10_000, timeout: 30_000 });
  await revalidateOrderPaths(orderId);
}

export async function updateOrderShippingFeeType(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '');
  const next = String(formData.get('shippingFeeType') ?? '');
  if (!orderId) throw new Error('缺少訂單');
  await assertLegacyOrderActionAllowed(orderId);
  if (!(VALID_SHIPPING_FEE_TYPES as readonly string[]).includes(next)) {
    throw new Error('運費類型錯誤');
  }
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      subtotal: true,
      discount: true,
      shippingMethod: true,
      cvsBrand: true,
    },
  });
  if (!order) throw new Error('訂單不存在');

  const { shippingFee, companyShippingCost } = resolveOrderShipping({
    shippingFeeType: next,
    shippingMethod: order.shippingMethod,
    cvsBrand: order.cvsBrand,
  });
  const total = orderTotalFromAmounts(
    Number(order.subtotal),
    Number(order.discount),
    shippingFee,
  );

  const carrier = shipmentCarrierFromOrder({
    shippingMethod: order.shippingMethod,
    cvsBrand: order.cvsBrand,
  });

  await prisma.$transaction(async tx => {
    await guardLegacyOrderTx(tx, orderId);
    await tx.order.update({
      where: { id: orderId },
      data: { shippingFeeType: next, shippingFee, companyShippingCost, total },
    });
    await tx.shipment.updateMany({
      where: { orderId },
      data: { carrier },
    });
  });

  await revalidateOrderPaths(orderId);
}

/** Separate release after receipt, never called from a payment callback. */
export async function releaseLambwolfPreorderShipment(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!orderId) throw new Error('缺少訂單');
  const actor = await assertLegacyOrderActionAllowed(orderId);
  await prisma.$transaction(async tx => {
    await guardLegacyOrderTx(tx, orderId);
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({
      where: { id: orderId }, include: { customer: true, items: true, shipments: { select: { status: true } } },
    });
    if (!order || order.deletedAt || order.archivedAt || order.omsStatus || order.source !== 'line'
        || order.externalStore !== 'line-chat' || order.paymentStatus !== 'paid' || !order.paidAt
        || order.status !== 'confirmed' || !order.items.some(item => isLambwolfPreorderSku(item.sku))) {
      throw new Error('不是已核帳且待到貨的 LINE Lambwolf 預購訂單');
    }
    if (order.shipments.some(shipment => shipment.status !== 'cancelled')) return;
    const stock = await tx.$queryRaw<Array<{ready: boolean}>>`SELECT hq_lw_assert_order_stock(${orderId}, true) AS ready`;
    if (stock[0]?.ready !== true) throw new Error('尚未核實進貨或規格，維持待到貨');
    const plan = planLineShopPreorderRelease(order);
    if (!plan.shipment) throw new Error('無法建立整筆預購出貨單');
    const { items, ...shipment } = plan.shipment;
    await tx.shipment.create({ data: { ...shipment, shipmentNumber: await nextShipmentNumber(tx), orderId, items: { create: items } } });
    await tx.statusAuditLog.create({ data: { entityType: 'order', entityId: orderId,
      previousStatus: order.status, newStatus: order.status, actorType: 'user', actorId: actor.userId,
      metadataJson: JSON.stringify({ action: 'lambwolf_verified_receipt_release', reviewerName: actor.name }) } });
  }, { maxWait: 10_000, timeout: 30_000 });
  await revalidateOrderPaths(orderId);
}

export async function approveOrderForShipment(formData: FormData) {
  const orderId = String(formData.get('orderId') ?? '').trim();
  if (!orderId) throw new Error('缺少訂單');
  await assertLegacyOrderActionAllowed(orderId);
  const reviewer = await getCurrentUser();
  if (!reviewer) throw new Error('請先登入客服帳號');

  await prisma.$transaction(async (tx) => {
    await guardLegacyOrderTx(tx, orderId);
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { customer: true, items: true, shipments: { where: { status: { not: 'cancelled' } } } },
    });
    if (!order) throw new Error('訂單不存在');
    if (order.omsStatus) throw new Error('OMS 訂單必須完成專用檢查與審核，不可使用舊出貨操作');
    if (!order.externalStore || !order.externalOrderId) {
      throw new Error('只有 Shopify 匯入訂單可使用此審核流程');
    }
    if (order.paymentStatus !== 'paid') throw new Error('訂單尚未付款，不能通過出貨審核');
    const recipientNameMissing =
      !order.customer?.name?.trim() || order.customer.name.trim() === 'Shopify 客戶';
    const shippingMissingFields = [
      ...(recipientNameMissing ? ['收件人'] : []),
      ...(!order.customer?.phone?.trim() ? ['電話'] : []),
      ...(order.shippingMethod === 'home' && !order.shippingAddress?.trim() ? ['地址'] : []),
      ...(order.shippingMethod === 'convenience' && !order.cvsBrand?.trim() ? ['超商'] : []),
      ...(order.shippingMethod === 'convenience' && !order.cvsStoreName?.trim()
        ? ['門市名稱']
        : []),
      ...(order.shippingMethod === 'convenience' && !order.shippingAddress?.trim()
        ? ['門市所在地']
        : []),
    ];
    if (shippingMissingFields.length > 0) {
      throw new Error(`配送資料尚未確認，請先補齊${shippingMissingFields.join('、')}`);
    }
    if (order.status !== 'pending_review') {
      if (order.status === 'confirmed' && order.shipments.length > 0) return;
      throw new Error('訂單不在待審核狀態');
    }
    if (order.shipments.length > 0) throw new Error('此訂單已有出貨單，請先檢查重複資料');
    // The guard returns false for non-Lambwolf orders without changing them.
    await tx.$queryRaw`SELECT hq_lw_assert_order_stock(${orderId}, true)`;

    const prefix = `SHP-${ymd()}-`;
    const last = await tx.shipment.findFirst({
      where: { shipmentNumber: { startsWith: prefix } },
      orderBy: { shipmentNumber: 'desc' },
      select: { shipmentNumber: true },
    });
    const seq = last ? Number(last.shipmentNumber.slice(prefix.length)) + 1 : 1;

    await tx.shipment.create({
      data: {
        shipmentNumber: `${prefix}${pad(seq, 4)}`,
        type: 'customer_order',
        status: 'pending',
        customerId: order.customerId,
        orderId: order.id,
        recipientName: order.customer?.name ?? null,
        recipientPhone: order.customer?.phone ?? null,
        recipientAddress: order.shippingAddress,
        carrier: shipmentCarrierFromOrder(order),
        notes: `客服 ${reviewer.name} 審核通過`,
        items: {
          create: order.items.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            sku: item.sku,
            quantity: item.quantity,
            weightGrams: item.weightGrams,
            unit: item.unit,
            variantKey: item.variantKey,
          })),
        },
      },
    });
    await tx.order.update({ where: { id: order.id }, data: { status: 'confirmed' } });
    await tx.statusAuditLog.create({
      data: {
        entityType: 'order',
        entityId: order.id,
        previousStatus: 'pending_review',
        newStatus: 'confirmed',
        actorType: 'supervisor',
        actorId: reviewer.userId,
        metadataJson: JSON.stringify({ reviewerName: reviewer.name, reviewerEmail: reviewer.email }),
      },
    });
  });

  await revalidateOrderPaths(orderId);
}

export async function searchCustomersForOrder(q: string, take = 40) {
  return searchCustomersForOrderForm(q, take);
}

async function assertLegacyOrderActionAllowed(orderId: string) {
  const user = await getCurrentUser();
  if (!user) throw new Error('請先登入 HQ');
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { omsStatus: true } });
  if (order?.omsStatus) throw new Error('OMS 訂單正在收單與檢查階段，不可使用舊的修改或出貨操作');
  return user;
}

export async function searchProductsForOrder(
  q: string,
  take = 40,
  scope: OrderFormProductScope = 'all',
  merchantId?: string,
  merchantOrderMode?: 'consignment' | 'wholesale' | 'jar_exchange',
) {
  return searchProductsForOrderForm(q, take, scope, merchantId, merchantOrderMode);
}
