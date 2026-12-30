'use server';
import { guardLegacyOrderTx } from '@/lib/shopify/legacy-gate';
import { catshomeShipmentHold } from '@/lib/orders/catshome-direct';

import { prisma } from '@/lib/prisma';
import {
  has711PickupInfo,
  hasConveniencePickupReady,
  is711Carrier,
  tryResolve711PickupFromForm,
} from '@/lib/carrier-cvs';
import { buildOrderUpdateFromShipmentStatus } from '@/lib/shipment-order-sync';
import {
  buildSubscriptionShipmentUpdate,
  refreshSubscriptionNextShipmentDate,
  type SubscriptionShipmentStatus,
} from '@/lib/subscription-shipment-status';
import { parsePlanContents, type PlanContentItem } from '@/lib/plan-contents';
import { SHIPPING_CARRIER_DELIVERY } from '@/lib/shipping-policy';
import {
  QIMU_DELIVERY_ADDRESS,
  QIMU_DELIVERY_PHONE,
  isQimuMerchantName,
} from '@/lib/stores/ensure-qimu-delivery';
import { isNextRedirect } from '@/lib/is-next-redirect';
import {
  canMarkJibaShipmentShipped,
  JIBA_PAYMENT_REVIEW_LABEL,
} from '@/lib/campaigns/jiba-two-piece/payment';
import {
  loadJibaChargeSourcesByOrderIds,
  resolveShipmentFulfillmentFee,
} from '@/lib/campaigns/jiba-two-piece/shipment-charge';
import { replaceJibaLegacyCatnipName } from '@/lib/campaigns/jiba-two-piece/constants';
import { CACHE_TAGS } from '@/lib/cache-tags';
import { bustCacheTags } from '@/lib/runtime-cache';
import {
  notifyMerchantShipmentSentLine,
  notifyShipmentSentLine,
  shouldNotifyShipmentSent,
} from '@/lib/shipment-line-notification';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Prisma } from '@prisma/client';
import { isOrderEditable } from '@/lib/orders/build-edit-initial';
import {
  assertShipmentStatusPersisted,
  shipmentStatusErrorMessage,
} from '@/lib/shipment-status-error';
import { normalizeStoredShopifyRecipient } from '@/lib/shopify/recipient-name';
import { displayOrderNumber } from '@/lib/orders/display-order-number';
import {
  isOmsShipmentActionable,
  omsStatusForShipmentStatus,
} from '@/lib/orders/oms';
import { resolveLegacyPieceVariantRepairs } from '@/lib/inventory/legacy-piece-variant';
import {
  recordMerchantDispatch,
  shouldRecordMerchantDispatch,
} from '@/lib/pos/shipment-dispatch-notification';
import { customerDeliveryNote } from '@/lib/order-notes';
import { pickingOrderItemSelect, shipmentGiftPacking, type GiftPacking } from '@/lib/shipment-picking-display';

const TRANSITIONS: Record<string, string[]> = {
  pending: ['packed', 'shipped', 'cancelled'],
  packed: ['shipped', 'pending', 'cancelled'],
  shipped: ['delivered', 'received', 'pending'],
  delivered: ['received', 'shipped', 'pending'],
  cancelled: [],
};

const SHIPMENT_TRANSACTION_OPTIONS = {
  maxWait: 15_000,
  timeout: 30_000,
} as const;
const SHIPMENT_TRANSACTION_MAX_ATTEMPTS = 4;
const SHIPMENT_TRANSACTION_RETRY_BASE_MS = 75;

function isRetryableTransactionError(error: unknown) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String(error.code)
      : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    code === 'P2034' ||
    /transaction failed to commit|write conflict|deadlock/i.test(message)
  );
}

async function retryShipmentCommit(operation: () => Promise<void>) {
  let lastError: unknown;
  for (let attempt = 0; attempt < SHIPMENT_TRANSACTION_MAX_ATTEMPTS; attempt += 1) {
    try {
      await operation();
      return;
    } catch (error) {
      lastError = error;
      const isLastAttempt = attempt === SHIPMENT_TRANSACTION_MAX_ATTEMPTS - 1;
      if (isLastAttempt || !isRetryableTransactionError(error)) throw error;
      const retryDelay = SHIPMENT_TRANSACTION_RETRY_BASE_MS * 2 ** attempt;
      console.warn(
        `[markShipmentStatus] retrying transaction after commit conflict (${attempt + 1}/${SHIPMENT_TRANSACTION_MAX_ATTEMPTS})`,
      );
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
    }
  }
  throw lastError;
}

async function commitShipmentStatus(
  operation: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  await retryShipmentCommit(async () => {
    await prisma.$transaction(async (tx) => {
      await operation(tx);
      // Surface deferred inventory/OMS failures before the transaction callback succeeds.
      await tx.$executeRawUnsafe('SET CONSTRAINTS ALL IMMEDIATE');
    }, SHIPMENT_TRANSACTION_OPTIONS);
  });
}

export type MarkShipmentStatusResult =
  | { ok: true; next: string; shipmentId: string }
  | { ok: false; error: string };

/** 詳情頁／面板表單用（必須回傳 void，才能當 form action） */
export async function markShipmentStatus(formData: FormData): Promise<void> {
  const inline = formData.get('inline') === '1';
  try {
    const result = await markShipmentStatusInner(formData);
    if (inline) {
      const params = new URLSearchParams();
      const queueStatus = String(formData.get('queueStatus') ?? '').trim();
      const queueType = String(formData.get('queueType') ?? '').trim();
      if (queueType) params.set('type', queueType);
      if (result.next === 'shipped') {
        // Stay in the originating queue after dispatch. The shipped row
        // disappears from 待出貨 after revalidation and is counted under 運送中.
        if (queueStatus) params.set('status', queueStatus);
        else params.set('status', 'pending');
        redirect(`/shipments?${params.toString()}`);
      }
      if (result.next === 'delivered') {
        params.set('status', 'delivered');
        params.set('s', result.shipmentId);
        params.set('delivered', '1');
        redirect(`/shipments?${params.toString()}`);
      }
      params.set('s', result.shipmentId);
      if (queueStatus) params.set('status', queueStatus);
      if (queueType) params.set('type', queueType);
      redirect(`/shipments?${params.toString()}`);
    }
    redirect(`/shipments/${result.shipmentId}`);
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    console.error('[markShipmentStatus]', error);
    const shipmentId = String(formData.get('shipmentId') ?? '').trim();
    const message = shipmentStatusErrorMessage(error);
    const params = new URLSearchParams();
    params.set('error', message.slice(0, 120));
    if (shipmentId) params.set('s', shipmentId);
    if (inline) {
      const queueStatus = String(formData.get('queueStatus') ?? '').trim();
      const queueType = String(formData.get('queueType') ?? '').trim();
      if (queueStatus) params.set('status', queueStatus);
      if (queueType) params.set('type', queueType);
      redirect(`/shipments?${params.toString()}`);
    }
    redirect(`/shipments/${shipmentId}?${params.toString()}`);
  }
}

/** 出貨隊列分段按鈕用：回傳結果給前端導向／顯示錯誤 */
export async function markShipmentStatusFromQueue(
  formData: FormData,
): Promise<MarkShipmentStatusResult> {
  const startedAt = Date.now();
  try {
    const result = await markShipmentStatusInner(formData);
    console.info('[shipment/queue-result]', { shipmentId: result.shipmentId, next: result.next, elapsedMs: Date.now() - startedAt });
    return { ok: true, next: result.next, shipmentId: result.shipmentId };
  } catch (error) {
    if (isNextRedirect(error)) throw error;
    console.error('[markShipmentStatusFromQueue]', error);
    return { ok: false, error: shipmentStatusErrorMessage(error) };
  }
}

async function markShipmentStatusInner(
  formData: FormData,
): Promise<{ next: string; shipmentId: string }> {
  const shipmentId = String(formData.get('shipmentId') ?? '');
  let next = String(formData.get('next') ?? '');
  let carrier = String(formData.get('carrier') ?? '').trim() || null;
  const trackingNumber = String(formData.get('trackingNumber') ?? '').trim() || null;
  const note = String(formData.get('note') ?? '').trim() || null;

  if (!shipmentId) throw new Error('缺少出貨單');

  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      items: true,
      order: {
        select: {
          orderNumber: true,
          source: true,
          shopifySnapshot: true,
          items: { select: { productId: true } },
          omsStatus: true,
          status: true,
          paymentStatus: true,
          externalStore: true,
          externalOrderId: true,
          shippingMethod: true,
          shippingAddress: true,
          cvsBrand: true,
          cvsStoreName: true,
        },
      },
      customer: {
        select: { name: true, lineUserId: true },
      },
      merchant: {
        select: {
          id: true,
          name: true,
          contactName: true,
          phone: true,
          address: true,
          preferredCarrier: true,
          pickupStoreName: true,
          settings: {
            select: {
              lineNotificationEnabled: true,
              bookingNotifyLineUserId: true,
            },
          },
        },
      },
    },
  });
  if (!shipment) throw new Error('出貨單不存在');
  const directHold = catshomeShipmentHold(shipment.order, shipment.items);
  if (directHold) throw new Error(directHold);
  if (shipment.order?.omsStatus && !isOmsShipmentActionable(shipment.order.omsStatus)) {
    throw new Error('請先到訂單頁完成 OMS 審核並建立出貨單，再進行備貨與寄出');
  }
  if (
    shipment.type === 'merchant_restock' &&
    shipment.status === 'received'
  ) {
    throw new Error('店家補貨已完成收貨，不可由 HQ 退回或變更狀態');
  }
  if (!['pending', 'packed', 'shipped', 'delivered', 'received', 'cancelled'].includes(next)) {
    throw new Error('狀態錯誤');
  }
  if (shipment.type === 'merchant_restock' && next === 'received') {
    throw new Error('店家補貨必須由 POS 驗收後入庫，HQ 不可直接完成');
  }
  if (shipment.type !== 'merchant_restock' && next === 'delivered') {
    // 一般客戶沒有 POS 驗收步驟；確認到貨即完成，避免永久停在待驗收。
    next = 'received';
  }

  const allowed = TRANSITIONS[shipment.status] ?? [];
  if (!allowed.includes(next)) {
    throw new Error(`「${shipment.status}」無法直接轉到「${next}」`);
  }
  if (
    next === 'shipped' &&
    !hasConveniencePickupReady({
      order: shipment.order,
      shipment,
    })
  ) {
    throw new Error('門市資料待確認：請先補齊超商與門市名稱');
  }
  // 已在途（shipped）再標「貨物到達」：不再重驗門市，避免舊單缺區域地址卡死
  const jibaSources = await loadJibaChargeSourcesByOrderIds([shipment.orderId]);
  const jiba = shipment.orderId ? jibaSources.get(shipment.orderId) ?? null : null;
  if (
    next === 'shipped' &&
    !canMarkJibaShipmentShipped({
      status: shipment.order?.status,
      paymentStatus: jiba?.paymentStatus ?? shipment.order?.paymentStatus,
      collected: jiba?.collectedDataJson,
      isJiba: Boolean(jiba),
    })
  ) {
    throw new Error(`此單仍在${JIBA_PAYMENT_REVIEW_LABEL}，不可標記已寄出`);
  }

  const now = new Date();
  const recordDispatch = shouldRecordMerchantDispatch({
    type: shipment.type,
    merchantId: shipment.merchantId,
    previousStatus: shipment.status,
    nextStatus: next,
  });
  const data: Prisma.ShipmentUpdateInput = { status: next };
  if (next === 'packed') data.packedAt = now;
  if (next === 'shipped') {
    data.packedAt = shipment.packedAt ?? now;
    data.shippedAt = now;
  }
  if (next === 'delivered') data.deliveredAt = now;
  if (next === 'received') {
    data.deliveredAt = shipment.deliveredAt ?? now;
    data.receivedAt = now;
  }
  if (next === 'cancelled') data.cancelledAt = now;
  if (next === 'pending') {
    data.shippedAt = null;
    data.deliveredAt = null;
    data.packedAt = null;
  }

  // 寄賣進貨：表單未帶物流時，沿用出貨單／店家預設（柒沐等直接送貨）
  if (shipment.type === 'merchant_restock' && (next === 'shipped' || next === 'delivered')) {
    const merchant = shipment.merchant;
    const resolvedCarrier =
      carrier ||
      shipment.carrier?.trim() ||
      merchant?.preferredCarrier?.trim() ||
      (merchant && isQimuMerchantName(merchant.name) ? SHIPPING_CARRIER_DELIVERY : null);

    if (resolvedCarrier) {
      carrier = resolvedCarrier;
      data.carrier = resolvedCarrier;
    }

    if (carrier === SHIPPING_CARRIER_DELIVERY || isQimuMerchantName(merchant?.name)) {
      data.carrier = SHIPPING_CARRIER_DELIVERY;
      carrier = SHIPPING_CARRIER_DELIVERY;
      const address =
        shipment.recipientAddress?.trim() ||
        merchant?.address?.trim() ||
        (isQimuMerchantName(merchant?.name) ? QIMU_DELIVERY_ADDRESS : '');
      const name =
        shipment.recipientName?.trim() ||
        merchant?.contactName?.trim() ||
        merchant?.name ||
        null;
      const phone =
        shipment.recipientPhone?.trim() ||
        merchant?.phone?.trim() ||
        (isQimuMerchantName(merchant?.name) ? QIMU_DELIVERY_PHONE : null);
      if (address) data.recipientAddress = address;
      if (name) data.recipientName = name;
      if (phone) data.recipientPhone = phone;
    }
  } else if (carrier !== null) {
    data.carrier = carrier;
  }

  if (trackingNumber !== null) data.trackingNumber = trackingNumber;

  if (is711Carrier(carrier)) {
    const pickup711 = tryResolve711PickupFromForm(formData, carrier);
    if (pickup711) {
      data.recipientName = pickup711.recipientName;
      data.recipientPhone = pickup711.recipientPhone;
      data.recipientAddress = pickup711.recipientAddress;
    } else if (
      shipment.type === 'merchant_restock' &&
      !has711PickupInfo({ ...shipment, carrier })
    ) {
      // 不要讓缺門市把整張出貨炸掉：改回沿用店家／既有收件，或改送貨
      const merchant = shipment.merchant;
      if (
        merchant?.preferredCarrier === SHIPPING_CARRIER_DELIVERY ||
        isQimuMerchantName(merchant?.name)
      ) {
        data.carrier = SHIPPING_CARRIER_DELIVERY;
        carrier = SHIPPING_CARRIER_DELIVERY;
        data.recipientAddress =
          shipment.recipientAddress?.trim() ||
          merchant?.address?.trim() ||
          QIMU_DELIVERY_ADDRESS;
        data.recipientName =
          shipment.recipientName?.trim() ||
          merchant?.contactName?.trim() ||
          merchant?.name ||
          null;
        data.recipientPhone =
          shipment.recipientPhone?.trim() ||
          merchant?.phone?.trim() ||
          QIMU_DELIVERY_PHONE;
      } else if (merchant?.address?.trim()) {
        data.carrier = merchant.preferredCarrier?.trim() || SHIPPING_CARRIER_DELIVERY;
        data.recipientAddress = merchant.address.trim();
        data.recipientName =
          shipment.recipientName?.trim() ||
          merchant.contactName?.trim() ||
          merchant.name;
        if (merchant.phone?.trim()) {
          data.recipientPhone = merchant.phone.trim();
        }
      }
      // 仍無資料時：只更新狀態，不覆寫收件欄位、不 throw
    }
  }

  if (note !== null) {
    data.notes = shipment.notes
      ? `${shipment.notes}\n[${next}] ${note}`
      : `[${next}] ${note}`;
  }

  const orderUpdate = shipment.orderId
    ? buildOrderUpdateFromShipmentStatus(next, {
        existingShippedAt: shipment.shippedAt,
        shipmentShippedAt: next === 'shipped' ? now : shipment.shippedAt,
      })
    : null;

  let legacyPieceRepairs: Array<{ itemId: string; variantKey: string }> = [];
  if (next === 'shipped') {
    const legacyPieceItems = shipment.items.filter(
      (item) => !item.variantKey && item.weightGrams == null && item.unit,
    );
    if (legacyPieceItems.length > 0) {
      const products = await prisma.product.findMany({
        where: { id: { in: [...new Set(legacyPieceItems.map((item) => item.productId))] } },
        select: {
          id: true,
          unit: true,
          priceTiers: {
            select: { id: true, unit: true, unitQty: true, weightGrams: true },
          },
        },
      });
      legacyPieceRepairs = resolveLegacyPieceVariantRepairs(legacyPieceItems, products);
    }
  }

  // 一般訂單使用單次資料庫交易，縮短連線池持有交易的時間。
  // Shopify / OMS / 訂閱單仍保留完整鎖定與同步檢查。
  const useShortAtomicCommit = Boolean(
    shipment.orderId &&
      orderUpdate &&
      !recordDispatch &&
      !shipment.order?.omsStatus &&
      !shipment.subscriptionShipmentId &&
      !(shipment.order?.externalStore && shipment.order?.externalOrderId),
  );

  if (useShortAtomicCommit && shipment.orderId && orderUpdate) {
    if (legacyPieceRepairs.length > 0) {
      await commitShipmentStatus(async (tx) => {
        for (const repair of legacyPieceRepairs) {
          await tx.shipmentItem.updateMany({
            where: { id: repair.itemId, variantKey: null },
            data: { variantKey: repair.variantKey },
          });
        }
        const updatedShipment = await tx.shipment.update({
          where: { id: shipmentId },
          data,
          select: { status: true },
        });
        await tx.order.update({
          where: { id: shipment.orderId! },
          data: orderUpdate,
        });
        assertShipmentStatusPersisted(updatedShipment.status, next);
      });
    } else {
      await retryShipmentCommit(async () => {
        const [updatedShipment] = await prisma.$transaction([
          prisma.shipment.update({
            where: { id: shipmentId },
            data,
            select: { status: true },
          }),
          prisma.order.update({
            where: { id: shipment.orderId! },
            data: orderUpdate,
          }),
        ]);
        assertShipmentStatusPersisted(updatedShipment.status, next);
      });
    }
  } else {
    // 先完成狀態更新；庫存寫入失敗不可讓「已寄出」整頁炸掉
    await commitShipmentStatus(async (tx) => {
      for (const repair of legacyPieceRepairs) {
        await tx.shipmentItem.updateMany({
          where: { id: repair.itemId, variantKey: null },
          data: { variantKey: repair.variantKey },
        });
      }
      if (shipment.orderId) {
        if (shipment.order?.omsStatus) {
          const freshOrder = await tx.order.findUnique({
            where: { id: shipment.orderId },
            select: { omsStatus: true, source: true, shopifySnapshot: true, items: { select: { productId: true } } },
          });
          const freshDirectHold = catshomeShipmentHold(freshOrder, shipment.items);
          if (freshDirectHold) throw new Error(freshDirectHold);
          if (!freshOrder || !isOmsShipmentActionable(freshOrder.omsStatus)) {
            throw new Error('請先到訂單頁完成 OMS 審核並建立出貨單，再進行備貨與寄出');
          }
        } else {
          await guardLegacyOrderTx(tx, shipment.orderId);
          if (shipment.order?.externalStore && shipment.order.externalOrderId) {
            const freshOrder = await tx.order.findUnique({ where: { id: shipment.orderId },
              select: { omsStatus: true, source: true, externalStore: true, externalOrderId: true, shopifySnapshot: true,
                items: { select: { productId: true } } } });
            const freshDirectHold = catshomeShipmentHold(freshOrder, shipment.items);
            if (freshDirectHold) throw new Error(freshDirectHold);
          }
        }
      }
      const updatedShipment = await tx.shipment.update({
        where: { id: shipmentId },
        data,
        select: { status: true },
      });
      assertShipmentStatusPersisted(updatedShipment.status, next);
      if (recordDispatch && shipment.merchantId) {
        await recordMerchantDispatch(tx, {
          merchantId: shipment.merchantId,
          shipmentId,
          occurredAt: now,
        });
      }

      if (shipment.orderId) {
        if (orderUpdate) {
          const nextOmsStatus = shipment.order?.omsStatus
            ? omsStatusForShipmentStatus(next)
            : null;
          await tx.order.update({
            where: { id: shipment.orderId },
            data: {
              ...orderUpdate,
              ...(nextOmsStatus ? { omsStatus: nextOmsStatus } : {}),
            },
          });
        }
      }

      if (shipment.subscriptionShipmentId) {
        if (next === 'shipped') {
          await tx.subscriptionShipment.update({
            where: { id: shipment.subscriptionShipmentId },
            data: buildSubscriptionShipmentUpdate('shipped', now),
          });
        } else if (next === 'delivered' || next === 'received') {
          await tx.subscriptionShipment.update({
            where: { id: shipment.subscriptionShipmentId },
            data: buildSubscriptionShipmentUpdate('delivered', now),
          });
        } else if (next === 'pending' || next === 'packed') {
          await tx.subscriptionShipment.update({
            where: { id: shipment.subscriptionShipmentId },
            data: buildSubscriptionShipmentUpdate(
              next as SubscriptionShipmentStatus,
              now,
            ),
          });
        } else if (next === 'cancelled') {
          await tx.subscriptionShipment.update({
            where: { id: shipment.subscriptionShipmentId },
            data: buildSubscriptionShipmentUpdate('skipped', now),
          });
        }

        const subRow = await tx.subscriptionShipment.findUnique({
          where: { id: shipment.subscriptionShipmentId },
          select: { subscriptionId: true },
        });
        if (subRow) {
          await refreshSubscriptionNextShipmentDate(tx, subRow.subscriptionId);
        }
      }
    });
  }

  const persistedShipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    select: { status: true },
  });
  if (!persistedShipment) throw new Error('出貨單不存在');
  assertShipmentStatusPersisted(persistedShipment.status, next);
  console.info('[shipment/queue-committed]', { shipmentId, next, persistedStatus: persistedShipment.status });

  // LINE 是出貨完成後的附加通知：未綁定、環境未設定或發送失敗，
  // 都不能回滾已成功的出貨狀態。只在首次進入 shipped 時通知，避免重送。
  if (shouldNotifyShipmentSent(shipment.status, next)) {
    const notification = await notifyShipmentSentLine({
      shipmentNumber: shipment.shipmentNumber,
      orderNumber: shipment.order?.orderNumber,
      customerName: shipment.customer?.name ?? shipment.recipientName,
      lineUserId: shipment.customer?.lineUserId,
      carrier: carrier ?? shipment.carrier,
      trackingNumber: trackingNumber ?? shipment.trackingNumber,
    }).catch((error) => ({
      status: 'failed' as const,
      error: error instanceof Error ? error.message : '未知錯誤',
    }));

    console.info('[shipment/line-notification]', {
      shipmentId,
      status: notification.status,
      ...(notification.status === 'failed' ? { error: notification.error } : {}),
    });

    if (shipment.type === 'merchant_restock' && shipment.merchant) {
      const merchantNotification = await notifyMerchantShipmentSentLine({
        shipmentNumber: shipment.shipmentNumber,
        merchantName: shipment.merchant.name,
        lineUserId: shipment.merchant.settings?.bookingNotifyLineUserId,
        notificationEnabled: shipment.merchant.settings?.lineNotificationEnabled,
        carrier: carrier ?? shipment.carrier,
        trackingNumber: trackingNumber ?? shipment.trackingNumber,
      }).catch((error) => ({
        status: 'failed' as const,
        error: error instanceof Error ? error.message : '未知錯誤',
      }));

      console.info('[shipment/merchant-line-notification]', {
        shipmentId,
        merchantId: shipment.merchant.id,
        status: merchantNotification.status,
        ...(merchantNotification.status === 'failed'
          ? { error: merchantNotification.error }
          : {}),
      });
    }
  }

  revalidatePath('/shipments');
  revalidatePath('/subscriptions/shipments');
  revalidatePath('/subscriptions');
  revalidatePath('/orders');
  revalidatePath('/dashboard');
  revalidatePath(`/shipments/${shipmentId}`);
  if (shipment.merchantId) revalidatePath(`/merchants/${shipment.merchantId}`);
  if (shipment.orderId) revalidatePath(`/orders/${shipment.orderId}`);
  if (shipment.subscriptionShipmentId) {
    const subShip = await prisma.subscriptionShipment.findUnique({
      where: { id: shipment.subscriptionShipmentId },
      select: { subscriptionId: true },
    });
    if (subShip) revalidatePath(`/subscriptions/${subShip.subscriptionId}`);
  }
  console.info('[shipment/queue-cache-start]', { shipmentId });
  await bustCacheTags(
    CACHE_TAGS.dashboard,
    CACHE_TAGS.shipmentQueueCounts,
    CACHE_TAGS.orderHubTotals,
    CACHE_TAGS.merchantsPortfolio,
  );
  console.info('[shipment/queue-cache-complete]', { shipmentId });

  return { next, shipmentId };
}

export type ShipmentPanelData = {
  id: string;
  shipmentNumber: string;
  status: string;
  type: string;
  recipientName: string | null;
  recipientPhone: string | null;
  recipientAddress: string | null;
  carrier: string | null;
  trackingNumber: string | null;
  customer: { id: string; name: string } | null;
  merchant: {
    id: string;
    name: string;
    contactName: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
    preferredCarrier: string | null;
    pickupStoreName: string | null;
  } | null;
  order: {
    id: string;
    orderNumber: string;
    displayOrderNumber: string;
    merchantOrderMode: string | null;
    status: string;
    shippingMethod: string;
    cvsBrand: string | null;
    cvsStoreId: string | null;
    cvsStoreName: string | null;
    shippingAddress: string | null;
    paymentStatus: string;
    shippingFeeType: string;
    total: string;
    shippingFee: string;
    editable: boolean;
    editBlockedReason: string | null;
    note: string | null;
  } | null;
  internalNotes: string | null;
  fulfillmentFeeLabel: string | null;
  paymentReviewHold: boolean;
  items: Array<{
    id: string;
    productName: string;
    sku: string;
    quantity: number;
    weightGrams: number | null;
    unit: string | null;
    giftPacking: GiftPacking | null;
  }>;
  subscription: {
    subscriptionNo: string;
    shipmentNo: string;
    planName: string | null;
    planContents: PlanContentItem[];
  } | null;
};

export async function fetchShipmentPanel(shipmentId: string): Promise<ShipmentPanelData | null> {
  const shipment = await prisma.shipment.findUnique({
    where: { id: shipmentId },
    include: {
      customer: { select: { id: true, name: true } },
      merchant: {
        select: {
          id: true,
          name: true,
          contactName: true,
          phone: true,
          address: true,
          city: true,
          preferredCarrier: true,
          pickupStoreName: true,
        },
      },
      order: { include: { items: { select: pickingOrderItemSelect } } },
      subscriptionShipment: {
        include: {
          subscription: { include: { plan: true } },
        },
      },
      items: { orderBy: { productName: 'asc' } },
    },
  });
  if (!shipment) return null;

  const jibaSources = await loadJibaChargeSourcesByOrderIds([shipment.orderId]);
  const fee = resolveShipmentFulfillmentFee({
    orderStatus: shipment.order?.status,
    shippingFeeType: shipment.order?.shippingFeeType,
    orderSource: shipment.order?.source,
    shippingFee: shipment.order?.shippingFee,
    jiba: shipment.orderId ? jibaSources.get(shipment.orderId) ?? null : null,
  });
  const orderEditable = shipment.order ? isOrderEditable(shipment.order) : null;

  return {
    id: shipment.id,
    shipmentNumber: shipment.shipmentNumber,
    status: shipment.status,
    type: shipment.type,
    recipientName: shipment.order?.omsStatus
      ? normalizeStoredShopifyRecipient(shipment.recipientName, shipment.order.shopifySnapshot)
      : shipment.recipientName,
    recipientPhone: shipment.recipientPhone,
    recipientAddress: shipment.recipientAddress,
    carrier: shipment.carrier,
    trackingNumber: shipment.trackingNumber,
    customer: shipment.customer,
    merchant: shipment.merchant,
    order: shipment.order
      ? {
          id: shipment.order.id,
          orderNumber: shipment.order.orderNumber,
          displayOrderNumber: displayOrderNumber(shipment.order),
          merchantOrderMode: shipment.order.merchantOrderMode,
          status: shipment.order.status,
          shippingMethod: shipment.order.shippingMethod,
          cvsBrand: shipment.order.cvsBrand,
          cvsStoreId: shipment.order.cvsStoreId,
          cvsStoreName: shipment.order.cvsStoreName,
          shippingAddress: shipment.order.shippingAddress,
          paymentStatus: shipment.order.paymentStatus,
          shippingFeeType: shipment.order.shippingFeeType,
          total: String(shipment.order.total),
          shippingFee: String(shipment.order.shippingFee),
          editable: orderEditable?.ok ?? false,
          editBlockedReason: orderEditable?.ok ? null : (orderEditable?.reason ?? null),
          note: customerDeliveryNote(shipment.order.note),
        }
      : null,
    internalNotes: shipment.notes?.trim() || null,
    fulfillmentFeeLabel: fee.isJiba ? fee.fulfillmentFeeLabel : null,
    paymentReviewHold: fee.paymentReviewHold,
    items: shipment.items.map((item) => ({
      id: item.id,
      productName: replaceJibaLegacyCatnipName(item.productName),
      sku: item.sku,
      quantity: item.quantity,
      weightGrams: item.weightGrams,
      unit: item.unit,
      giftPacking: shipmentGiftPacking(item, shipment.order?.items),
    })),
    subscription: shipment.subscriptionShipment
      ? {
          subscriptionNo: shipment.subscriptionShipment.subscription.subscriptionNo,
          shipmentNo: shipment.subscriptionShipment.shipmentNo,
          planName: shipment.subscriptionShipment.subscription.plan?.name ?? null,
          planContents: parsePlanContents(
            shipment.subscriptionShipment.subscription.plan?.contents,
          ),
        }
      : null,
  };
}
