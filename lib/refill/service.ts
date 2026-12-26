import { failedPreorderUnderReview, hasPaymentReview, orderReviewSelection, type OrderReviewEvidence } from '@/lib/refill/payment-review';
import { assertRefillStockAvailable, refillHoldCounts, requireRefillPreorderStore, unavailableRefillStore } from '@/lib/refill/stock-holds';
import { REFILL_QUERY_INTERVAL_MS, claimAndReconcileRefillPayment } from '@/lib/refill/payment-reconciliation';
import { isEcpayCheckoutAllowed, isEcpayConfigured, isPreviewCardRun, previewCardMemberAllowed } from '@/lib/payments/ecpay/config';
import { blockingRefillPayments, isUnresolvedRefillPayment, refillPaymentState, type RefillPaymentSnapshot } from '@/lib/refill/payment-state';
import { memberPreorders } from '@/lib/refill/member-preorders';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  REFILL_ACTIVE_STATUSES,
  REFILL_CHECKOUT_TRANSACTION,
  amountsForOrderType,
  type RefillOrderType,
  type RefillOrderStatus,
} from '@/lib/refill/constants';
import { RefillError } from '@/lib/refill/errors';
import { writeRefillAudit } from '@/lib/refill/audit';
import { formatLocalDate, formatLocalTime } from '@/lib/booking/availability';
import { assertTransition } from '@/lib/refill/transitions';
import { listActiveRefillFlavours } from '@/lib/jar-exchange/refill-flavours';
import { REFILL_INTRO_PRODUCTS } from '@/lib/jar-exchange/refill-plan-content';
import { resolveCustomerJarMerchantId, type CustomerStoreIdentity } from '@/lib/jar-exchange/customer-store-attribution';
import { merchantToStoreSlug } from '@/lib/stores/sync-merchant-stores';
import { phoneTrial, priorCardTrialId, trialConflict, trialKey, trialPrefix } from '@/lib/refill/preview-card';
import { phoneSlotAvailable } from '@/lib/refill/preview-phone-stock';

/**
 * Count jar ownership evidence for refill pricing.
 *
 * LINE serial registration is the customer-facing source of truth and stores a
 * claimed 8-digit serial as status='used'. The older delivery flow stored the
 * jar currently held by the customer as status='issued'. Both prove that this
 * is not the customer's first jar. Do not require an unlocked refill order
 * here: a pending order must not make an existing customer fall back to the
 * NT$129 first-jar price on refresh.
 */
export function refillJarOwnershipWhere(customerId: string): Prisma.JarCodeWhereInput {
  return {
    redeemedByCustomerId: customerId,
    // A credited code keeps status=used for historical point counts after return.
    returnedAt: null,
    status: { in: ['used', 'issued'] },
  };
}

/** A jar can fund exactly one new exchange order at a time. */
export function refillJarReservationWhere(
  customerId: string,
): Prisma.JarCodeWhereInput {
  return {
    ...refillJarOwnershipWhere(customerId),
    lockedByRefillOrderId: null,
  };
}

async function reserveAvailableJar(
  tx: Prisma.TransactionClient,
  input: { customerId: string; refillOrderId: string },
) {
  // A concurrent order may win the first candidate between findFirst and
  // updateMany. Retry a small bounded number of times so another unlocked jar
  // can be selected without ever allowing the same jar to fund two orders.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = await tx.jarCode.findFirst({
      where: refillJarReservationWhere(input.customerId),
      orderBy: [{ redeemedAt: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, code: true },
    });
    if (!candidate) return null;

    const claimed = await tx.jarCode.updateMany({
      where: {
        id: candidate.id,
        ...refillJarReservationWhere(input.customerId),
      },
      data: { lockedByRefillOrderId: input.refillOrderId },
    });
    if (claimed.count === 1) return candidate;
  }
  return null;
}

export function canRefreshRefillQualification(input: {
  status: string;
  blockingPaymentCount: number;
}): boolean {
  return (
    ['draft', 'payment_failed'].includes(input.status) &&
    input.blockingPaymentCount === 0
  );
}

/**
 * Customer cancellation is intentionally narrower than the state machine.
 * Once a checkout has been opened, only an operator may resolve the order so
 * a late payment callback cannot revive a customer-cancelled order.
 */
export function canCustomerCancelRefillOrder(input: {
  status: string;
  blockingPaymentCount: number;
}): boolean {
  return (
    ['draft', 'payment_failed'].includes(input.status) &&
    input.blockingPaymentCount === 0
  );
}

export async function cancelUnpaidRefillOrder(input: {
  orderId: string;
  customerId: string;
  reason?: string | null;
}) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM refill_orders WHERE id = ${input.orderId} FOR UPDATE`,
    );

    const order = await tx.refillOrder.findUnique({
      where: { id: input.orderId },
      include: {
        ...orderReviewSelection,
        payments: {
          select: { status: true, callbackPayload: true },
        },
      },
    });
    if (!order || order.customerId !== input.customerId) {
      throw new RefillError('找不到這筆換罐訂單', 'ORDER_NOT_FOUND', 404);
    }

    if (order.status === 'cancelled') {
      const released = await tx.jarCode.updateMany({
        where: { lockedByRefillOrderId: order.id },
        data: { lockedByRefillOrderId: null },
      });
      return { order, repeated: true as const, releasedJarCount: released.count };
    }

    if (
      !canCustomerCancelRefillOrder({
        status: order.status,
        blockingPaymentCount: hasPaymentReview(order) ? 1 : blockingRefillPayments(order),
      })
    ) {
      throw new RefillError(
        '這筆訂單已進入付款流程，請聯絡匠寵客服協助取消',
        'ORDER_CANNOT_BE_CANCELLED',
        409,
      );
    }

    assertTransition(order.status as RefillOrderStatus, 'cancelled');
    const updated = await tx.refillOrder.update({
      where: { id: order.id },
      data: { status: 'cancelled' },
    });
    const released = await tx.jarCode.updateMany({
      where: { lockedByRefillOrderId: order.id },
      data: { lockedByRefillOrderId: null },
    });
    await writeRefillAudit(tx, {
      refillOrderId: order.id,
      action: 'order_cancelled_by_customer',
      actorType: 'customer',
      actorId: input.customerId,
      merchantId: order.merchantId,
      detail: {
        previousStatus: order.status,
        reason: input.reason?.trim() || null,
        releasedJarCount: released.count,
      },
    });

    return {
      order: updated,
      repeated: false as const,
      releasedJarCount: released.count,
    };
  });
}

async function refreshUnpaidOrderQualification(
  orderId: string,
  customerId: string,
) {
  return prisma.$transaction(async (tx) => {
    // Serialize qualification refreshes for the same order. Without this row
    // lock, two simultaneous page loads could each reserve a different jar for
    // one order even though each individual jar claim is atomic.
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM refill_orders WHERE id = ${orderId} FOR UPDATE`,
    );
    const order = await tx.refillOrder.findUnique({
      where: { id: orderId },
      include: {
        ...orderReviewSelection,
        payments: {
          select: { status: true, callbackPayload: true },
        },
      },
    });
    if (!order || order.customerId !== customerId) return order;

    // Never reprice an order after a checkout was opened or paid. Those cases
    // require the immutable payment snapshot and an explicit review instead.
    if (
      !canRefreshRefillQualification({
        status: order.status,
        blockingPaymentCount: hasPaymentReview(order) ? 1 : blockingRefillPayments(order),
      })
    ) {
      return order;
    }

    let reservedJar = await tx.jarCode.findFirst({
      where: {
        lockedByRefillOrderId: order.id,
        ...refillJarOwnershipWhere(customerId),
      },
      select: { id: true, code: true },
    });

    if (!reservedJar) {
      await tx.jarCode.updateMany({
        where: { lockedByRefillOrderId: order.id },
        data: { lockedByRefillOrderId: null },
      });
      reservedJar = await reserveAvailableJar(tx, {
        customerId,
        refillOrderId: order.id,
      });
    }

    const orderType: RefillOrderType = reservedJar ? 'exchange' : 'first';
    const amounts = amountsForOrderType(orderType);
    const oldContainerSerial = reservedJar?.code ?? null;
    const unchanged =
      order.orderType === orderType &&
      order.deliveryMode === orderType &&
      order.baseAmount === amounts.baseAmount &&
      order.extraAmount === amounts.extraAmount &&
      order.totalAmount === amounts.totalAmount &&
      order.oldContainerSerial === oldContainerSerial;
    if (unchanged) return order;

    const updated = await tx.refillOrder.update({
      where: { id: order.id },
      data: {
        orderType,
        deliveryMode: orderType,
        baseAmount: amounts.baseAmount,
        extraAmount: amounts.extraAmount,
        totalAmount: amounts.totalAmount,
        oldContainerSerial,
      },
    });
    await writeRefillAudit(tx, {
      refillOrderId: order.id,
      action: 'order_qualification_refreshed',
      actorType: 'system',
      merchantId: order.merchantId,
      detail: {
        previousOrderType: order.orderType,
        orderType,
        previousTotalAmount: order.totalAmount,
        totalAmount: amounts.totalAmount,
        reservedJarCode: oldContainerSerial,
      },
    });
    return updated;
  });
}

export async function countIssuedJars(customerId: string): Promise<number> {
  return prisma.jarCode.count({
    where: refillJarOwnershipWhere(customerId),
  });
}

export async function listRefillBookings(input: {
  customerId: string;
  storeId?: string | null;
}) {
  const now = new Date();
  const rows = await prisma.appointment.findMany({
    where: {
      customerId: input.customerId,
      status: 'confirmed',
      startsAt: { gte: now },
      ...(input.storeId
        ? {
            OR: [
              { merchantId: input.storeId },
              { merchant: { merchantId: input.storeId } },
            ],
          }
        : {}),
    },
    orderBy: { startsAt: 'asc' },
    take: 20,
    include: {
      merchant: { select: { id: true, name: true, merchantId: true } },
    },
  });

  const appointmentIds = rows.map((r) => r.id);
  const activeOrders = appointmentIds.length
    ? await prisma.refillOrder.findMany({
        where: {
          appointmentId: { in: appointmentIds },
          status: { in: [...REFILL_ACTIVE_STATUSES] },
        },
        select: { id: true, appointmentId: true, status: true, totalAmount: true },
      })
    : [];
  const byAppt = new Map(activeOrders.map((o) => [o.appointmentId, o]));

  return rows.map((r) => {
    const active = byAppt.get(r.id) ?? null;
    return {
      appointmentId: r.id,
      petName: r.petName,
      serviceName: r.serviceName,
      date: formatLocalDate(r.startsAt),
      time: formatLocalTime(r.startsAt),
      startsAt: r.startsAt.toISOString(),
      merchantId: r.merchantId,
      merchantName: r.merchant.name,
      merchantCode: r.merchant.merchantId,
      activeOrderId: active?.id ?? null,
      activeOrderStatus: active?.status ?? null,
    };
  });
}

/** 會員、店家與 POS 的對應必須一致。舊店下架時，不可只憑同名改到新店。 */
export async function boundPreorderStore(customer: CustomerStoreIdentity) {
  const key = customer.storeId?.trim() || customer.signupStore?.trim();
  if (!key && !customer.storeName?.trim()) {
    throw new RefillError('請先補上合作店家。', 'STORE_NOT_BOUND', 409);
  }
  const merchantId = await resolveCustomerJarMerchantId(customer);
  if (!merchantId) throw unavailableRefillStore();
  const store = await requireRefillPreorderStore(merchantId);
  if (key === merchantId || key === store.merchantCode) return store;
  if (key && key !== store.storeSlug) {
    const row = await prisma.store.findUnique({ where: { slug: store.storeSlug }, select: { id: true } });
    if (row?.id !== key) throw unavailableRefillStore();
  }
  if (!key || merchantToStoreSlug(store.merchantCode) !== store.storeSlug) {
    const sameName = await prisma.merchant.findMany({
      where: { name: { equals: store.merchantName, mode: 'insensitive' } },
      select: { id: true }, take: 2,
    });
    if (sameName.length !== 1 || sameName[0].id !== merchantId) throw unavailableRefillStore();
  }
  return store;
}

export async function getRefillEligibility(input: {
  customerId: string;
  customerName: string;
  checkoutKey?: string;
}) {
  const checkoutKey = input.checkoutKey;
  const [issuedCount, customer, activeFlavours, openPage, recovered] = await Promise.all([
    countIssuedJars(input.customerId),
    prisma.customer.findUnique({
      where: { id: input.customerId },
      select: {
        name: true,
        petName: true,
        signupStore: true,
        storeId: true,
        storeName: true,
      },
    }),
    listActiveRefillFlavours(),
    memberPreorders(input.customerId, 'open'),
    // An identical flavour and amount in another tab cannot identify this request.
    typeof checkoutKey === 'string' && /^line-refill-[a-zA-Z0-9-]{1,80}$/.test(checkoutKey)
      ? prisma.refillOrder.findUnique({
          where: { idempotencyKey: checkoutKey, customerId: input.customerId },
          select: { id: true },
        })
      : null,
  ]);
  if (!customer) {
    throw new RefillError('請先完成會員註冊。', 'NOT_REGISTERED', 404);
  }
  const storeAccess = await boundPreorderStore(customer);
  const merchantId = storeAccess.merchantId;
  const hasIssuedJar = issuedCount > 0;
  const orderType: RefillOrderType = hasIssuedJar ? 'exchange' : 'first';
  const amounts = amountsForOrderType(orderType);

  // Keep the original reservation's pricing. Only a new exchange needs another free jar.
  const [stockedFlavours, availableJar] = await Promise.all([
    prisma.merchantRefillStock.findMany({
      where: {
        store: { slug: storeAccess.storeSlug },
        isAvailable: true,
        quantity: { gt: 0 },
      },
      select: { flavourId: true, quantity: true },
    }),
    hasIssuedJar ? prisma.jarCode.findFirst({
      where: refillJarReservationWhere(input.customerId), select: { id: true },
    }) : null,
  ]);
  const holds = await refillHoldCounts(prisma, merchantId, stockedFlavours.map(row => row.flavourId));
  const availableFlavourIds = new Set(stockedFlavours
    .filter(row => row.quantity > (holds.get(row.flavourId) ?? 0))
    .map(row => row.flavourId));
  const phone = phoneTrial();
  if (phone && merchantId === 'merchant_haohao') {
    const prior = openPage.orders.find(item => item.id === phone.prior);
    const flavourId = prior?.requestedFlavourId;
    if (flavourId && prior.flavourName === '菜菜雞') {
      availableFlavourIds.delete(flavourId);
      if (await phoneSlotAvailable(prisma, phone, { customerId: input.customerId, merchantId, flavourId }, 'offer')) {
        availableFlavourIds.add(flavourId);
      }
    }
  }

  const productDetails = new Map<string, (typeof REFILL_INTRO_PRODUCTS)[number]>(
    REFILL_INTRO_PRODUCTS.map((item) => [item.name, item]),
  );
  const flavours = activeFlavours
    .filter((flavour) => productDetails.has(flavour.name))
    .map((flavour) => ({
      id: flavour.id,
      code: flavour.code,
      available: availableFlavourIds.has(flavour.id),
      name: flavour.name,
      imageUrl: flavour.imageUrl,
      size: productDetails.get(flavour.name)?.size ?? flavour.label,
      description: productDetails.get(flavour.name)?.description ?? '',
      fulfillmentNote: productDetails.get(flavour.name)?.fulfillmentNote ?? '依合作店供應',
    }));

  return {
    registered: true,
    customerName: customer.name ?? input.customerName,
    petName: customer.petName,
    hasIssuedJar,
    hasAvailableJar: !!availableJar,
    issuedJarCount: issuedCount,
    orderType,
    amount: amounts.totalAmount,
    message: hasIssuedJar
      ? null
      : '目前沒有可使用的空罐紀錄，這次請選首罐 NT$129。',
    store: {
      merchantId: storeAccess.merchantId,
      merchantCode: storeAccess.merchantCode,
      name: customer.storeName ?? storeAccess.merchantName,
    },
    flavours,
    openOrders: openPage.orders,
    moreOpenOrders: openPage.more,
    recoveredOrderId: recovered?.id ?? null,
  };
}

export async function createRefillOrder(input: {
  customerId: string;
  requestedFlavourId: string;
  requestedOrderType: RefillOrderType;
  /** 前端傳入金額一律忽略 */
  clientAmount?: number;
  idempotencyKey?: string | null;
  previewPriorOrderId?: string;
  /** Authenticated Preview admin action only. Never accept this from a checkout request. */
  previewAdminId?: string;
}) {
  const customer = await prisma.customer.findUnique({
    where: { id: input.customerId },
    select: {
      customerId: true,
      petName: true,
      signupStore: true,
      storeId: true,
      storeName: true,
    },
  });
  if (!customer) throw new RefillError('請先完成會員註冊。', 'NOT_REGISTERED', 404);
  if (!['first', 'exchange'].includes(input.requestedOrderType)) {
    throw new RefillError('請選擇第一次買罐或換罐。', 'ORDER_TYPE_REQUIRED', 400);
  }
  const preorderStore = await boundPreorderStore(customer);
  const merchantId = preorderStore.merchantId;
  const flavour = await prisma.refillFlavour.findFirst({
    where: {
      id: input.requestedFlavourId,
      isActive: true,
      name: { in: REFILL_INTRO_PRODUCTS.map((item) => item.name) },
    },
    select: { id: true, name: true },
  });
  if (!flavour) {
    throw new RefillError('請選擇目前可預購的換罐品項。', 'FLAVOUR_NOT_AVAILABLE', 400);
  }

  if (isPreviewCardRun() && (!previewCardMemberAllowed(customer.customerId) ||
      input.requestedOrderType !== 'first' || flavour.name !== '菜菜雞' ||
      preorderStore.merchantName !== '好好寵物美容' || amountsForOrderType('first').totalAmount !== 129)) {
    throw new RefillError('本次僅開放指定測試會員預購好好寵物美容的菜菜雞首罐。', 'PREVIEW_ORDER_SCOPE', 409);
  }

  const prior = priorCardTrialId();
  if ((input.previewPriorOrderId !== undefined && (!prior || prior !== input.previewPriorOrderId)) ||
      input.idempotencyKey?.trim().startsWith(trialPrefix)) throw trialConflict();
  const separate = prior && input.previewPriorOrderId === prior;
  const phone = phoneTrial();
  const adminId = input.previewAdminId?.trim();
  if ((phone && !separate) || (input.previewAdminId !== undefined && (!adminId || !phone))) throw trialConflict();
  const idem = separate ? trialKey(input.customerId, prior) : input.idempotencyKey?.trim() ||
    `refill:${input.customerId}:${merchantId}:${flavour.id}:${Date.now()}`;

  const identity = {
    customerId: input.customerId,
    merchantId,
    requestedFlavourId: flavour.id,
    orderType: input.requestedOrderType,
  };
  function reuse<T extends { customerId: string; merchantId: string; requestedFlavourId: string | null; orderType: string }>(order: T) {
    if (order.customerId !== identity.customerId || order.merchantId !== identity.merchantId ||
        order.requestedFlavourId !== identity.requestedFlavourId || order.orderType !== identity.orderType) {
      throw new RefillError('這次選擇與原預購不符，請重新確認。', 'ORDER_REQUEST_MISMATCH', 409);
    }
    return { order, reused: true as const };
  }

  try {
    return await prisma.$transaction(async (tx) => {
      // Two tabs may generate different keys for the same checkout. Serialize
      // their active-order check before reserving a jar or creating a draft.
      await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${input.customerId} FOR NO KEY UPDATE`;
      if (adminId) {
        const actor = await tx.user.findUnique({ where: { id: adminId }, select: { role: true } });
        if (actor?.role !== 'admin' || !phoneTrial()) throw trialConflict();
      }
      const existing = await tx.refillOrder.findUnique({ where: { idempotencyKey: idem } });
      const existingMatch = existing ? reuse(existing) : null;
      if (existingMatch && existingMatch.order.status !== 'draft') return existingMatch;
      const review = await failedPreorderUnderReview(tx, identity);
      if (review) {
        if (prior) throw trialConflict();
        return reuse(review);
      }
      if (existingMatch) return existingMatch;
      if (separate && !phone) {
        const source = await tx.refillOrder.findUnique({
          where: { id: prior },
          include: { payments: { select: { provider: true, purpose: true, status: true, amount: true } } },
        });
        const receipt = source?.payments[0];
        if (!source || source.customerId !== input.customerId || source.merchantId !== merchantId ||
            source.requestedFlavourId !== flavour.id || source.status !== 'paid_waiting_return' ||
            source.orderType !== 'first' || source.deliveryMode !== 'first' || !source.paidAt ||
            source.baseAmount !== 129 || source.totalAmount !== 129 || source.extraAmount !== 0 ||
            source.payments.length !== 1 || receipt?.provider !== 'ecpay' || receipt.purpose !== 'refill' ||
            receipt.status !== 'paid' || receipt.amount !== 129) throw trialConflict();
      }
      const active = await tx.refillOrder.findFirst({
        where: { ...identity, status: { in: [...REFILL_ACTIVE_STATUSES] },
          ...(phone ? { id: { notIn: [phone.prior, phone.lookup] } } : separate ? { id: { not: prior } } : {}) },
        orderBy: { createdAt: 'desc' },
      });
      if (prior && (separate ? active : !active)) throw trialConflict();
      if (active) return reuse(active);
      if (phone) {
        if (!await phoneSlotAvailable(tx, phone, { customerId: input.customerId, merchantId, flavourId: flavour.id }, 'create')) {
          throw trialConflict();
        }
      } else {
        await assertRefillStockAvailable(tx, merchantId, flavour.id);
      }

      const requestedAmounts = amountsForOrderType(input.requestedOrderType);
      let created = await tx.refillOrder.create({
        data: {
          customerId: input.customerId,
          appointmentId: null,
          merchantId,
          petName: customer.petName,
          requestedFlavourId: flavour.id,
          orderType: input.requestedOrderType,
          baseAmount: requestedAmounts.baseAmount,
          extraAmount: requestedAmounts.extraAmount,
          totalAmount: requestedAmounts.totalAmount,
          status: 'draft',
          deliveryMode: input.requestedOrderType,
          idempotencyKey: idem,
        },
      });

      const reservedJar = input.requestedOrderType === 'exchange'
        ? await reserveAvailableJar(tx, {
            customerId: input.customerId,
            refillOrderId: created.id,
          })
        : null;
      if (input.requestedOrderType === 'exchange' && !reservedJar) {
        throw new RefillError(
          '目前沒有可使用的空罐紀錄，請先輸入罐身序號，或選擇第一次買罐。',
          'NO_RETURNABLE_JAR',
          409,
        );
      }
      const orderType = input.requestedOrderType;
      const amounts = requestedAmounts;

      if (reservedJar) {
        created = await tx.refillOrder.update({
          where: { id: created.id },
          data: {
            orderType,
            deliveryMode: orderType,
            baseAmount: amounts.baseAmount,
            extraAmount: amounts.extraAmount,
            totalAmount: amounts.totalAmount,
            oldContainerSerial: reservedJar.code,
          },
        });
      }

      await writeRefillAudit(tx, {
        refillOrderId: created.id,
        action: 'order_created',
        actorType: adminId ? 'system' : 'customer',
        actorId: adminId ?? input.customerId,
        merchantId,
        detail: {
          ...(adminId && { previewMobileDraft: true }),
          requestedFlavourId: flavour.id,
          requestedFlavourName: flavour.name,
          requestedOrderType: input.requestedOrderType,
          orderType,
          totalAmount: amounts.totalAmount,
          reservedJarCode: reservedJar?.code ?? null,
          clientAmountIgnored: input.clientAmount ?? null,
        },
      });
      return { order: created, reused: false as const };
    }, REFILL_CHECKOUT_TRANSACTION);
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
    const again = await prisma.refillOrder.findUnique({ where: { idempotencyKey: idem } });
    if (again) return reuse(again);
    throw e;
  }
}

async function loadCustomerOrder(orderId: string, customerId: string) {
  const order = await prisma.refillOrder.findUnique({
    where: { id: orderId },
    include: {
      ...orderReviewSelection,
      merchant: { select: { id: true, name: true, merchantId: true } },
      appointment: {
        select: { id: true, startsAt: true, petName: true, status: true, serviceName: true },
      },
      deliveredFlavour: { select: { id: true, name: true, weightGrams: true } },
      requestedFlavour: { select: { id: true, name: true, weightGrams: true } },
      payments: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, purpose: true, amount: true, status: true, provider: true,
          merchantTradeNo: true, createdAt: true, updatedAt: true, callbackPayload: true,
        },
      },
    },
  });
  if (!order || order.customerId !== customerId) {
    throw new RefillError('找不到這筆換罐訂單。', 'ORDER_NOT_FOUND', 404);
  }
  return order;
}

// Read-only receipt view. Never fall through to the normal order lookup:
// it can initiate reconciliation for an unresolved payment.
export async function getCollectedRefillOrderForCustomer(orderId: string, customerId: string) {
  const order = await loadCustomerOrder(orderId, customerId);
  if (order.status !== 'completed' || !order.paidAt || hasPaymentReview(order) ||
      order.payments.some(isUnresolvedRefillPayment)) {
    throw new RefillError('找不到這筆換罐訂單。', 'ORDER_NOT_FOUND', 404);
  }
  return serializeOrder(order);
}

export async function getRefillOrderForCustomer(orderId: string, customerId: string) {
  const order = await loadCustomerOrder(orderId, customerId);
  const phone = phoneTrial();
  if (phone && (order.id === phone.prior || order.id === phone.lookup)) return serializeOrder(order);
  const state = refillPaymentState(order);
  if ((order.status === 'draft' || order.status === 'payment_failed') &&
      !hasPaymentReview(order) && await failedPreorderUnderReview(prisma, order)) {
    return { ...serializeOrder(order), canPay: false, canCancel: false, canSelectAnotherFlavour: false, paymentReview: true };
  }
  if (phone && order.status === 'draft') {
    const view = serializeOrder(order);
    const previewPhoneDraft = view.canPay && !order.paidAt && order.payments.length === 0 &&
      order.idempotencyKey === trialKey(customerId, phone.prior) && order.orderType === 'first' &&
      order.merchant.merchantId === 'MER-0029' && order.merchant.name === '好好寵物美容' &&
      order.requestedFlavour?.name === '菜菜雞' && order.totalAmount === 129;
    return { ...view, previewPhoneDraft, canPay: previewPhoneDraft, canCancel: false };
  }
  if (hasPaymentReview(order) || !state.paymentPending || !isEcpayCheckoutAllowed() || !isEcpayConfigured()) {
    return serializeOrder(order);
  }

  // Local UI refreshes are cheap. Only the server may request a reconciliation
  // and a second tab must not issue another query during the provider cooldown.
  const now = new Date();
  const due = now.getTime() - REFILL_QUERY_INTERVAL_MS;
  const attempt = order.payments.find(p =>
    p.provider === 'ecpay' && isUnresolvedRefillPayment(p)
    && p.createdAt.getTime() <= due && p.updatedAt.getTime() <= due);
  if (!attempt) return serializeOrder(order);
  // Missing pilot metadata must not turn a Preview read into an unscoped lookup.
  const preview = process.env.VERCEL_ENV?.trim() === 'preview' || process.env.APP_ENV?.trim() === 'preview'
    ? await import('@/lib/refill/preview-payment-reconciliation') : null;
  const scope = preview?.previewOwnerLookupScope(customerId, attempt.merchantTradeNo);
  if (scope === null) return serializeOrder(order);
  const outcome = await claimAndReconcileRefillPayment({
    orderId: order.id, customerId, orderStatus: order.status, attempt, now, scope,
  });
  if (preview && outcome && !outcome.updated) {
    await preview.reviewUnconfirmedPreviewPayment(attempt, order.id, customerId, now);
  }
  // Both the signed query and an independent server callback may have settled
  // this order while the customer was waiting. Never infer payment from a URL.
  return serializeOrder(await loadCustomerOrder(orderId, customerId));
}

export function serializeOrder(order: OrderReviewEvidence & {
  id: string;
  status: string;
  orderType: string;
  deliveryMode: string;
  baseAmount: number;
  extraAmount: number;
  totalAmount: number;
  petName: string | null;
  oldContainerSerial: string | null;
  newContainerSerial: string | null;
  missingContainerNote: string | null;
  paidAt: Date | null;
  completedAt: Date | null;
  merchant: { id: string; name: string; merchantId: string };
  appointment: {
    id: string;
    startsAt: Date;
    petName: string | null;
    status: string;
    serviceName: string;
  } | null;
  deliveredFlavour?: { id: string; name: string; weightGrams: number } | null;
  deliveredQuantity?: number | null;
  requestedFlavour?: { id: string; name: string; weightGrams: number } | null;
  payments?: RefillPaymentSnapshot[];
}) {
  const payments = order.payments ?? [];
  const paymentReview = hasPaymentReview({ id: order.id, merchantId: order.merchant.id, auditLogs: order.auditLogs });
  const { canPay, paymentPending, extraDueAmount } = refillPaymentState(order);
  const canCancel = canCustomerCancelRefillOrder({
    status: order.status,
    blockingPaymentCount: blockingRefillPayments(order),
  });
  return {
    id: order.id,
    status: paymentPending && order.status !== 'awaiting_extra_payment' ? 'payment_pending' : order.status,
    paymentReview,
    paymentPending,
    canPay: canPay && !paymentReview && (!isPreviewCardRun() ||
      (order.status === 'draft' && order.orderType === 'first' && payments.length === 0)),
    canCancel: canCancel && !paymentReview,
    canSelectAnotherFlavour: canCancel && !paymentReview && !paymentPending && !isPreviewCardRun() && !!order.requestedFlavour?.id,
    extraPaymentRestricted: order.status === 'awaiting_extra_payment' && isPreviewCardRun(),
    extraDueAmount,
    orderType: order.orderType,
    deliveryMode: order.deliveryMode,
    baseAmount: order.baseAmount,
    extraAmount: order.extraAmount,
    totalAmount: order.totalAmount,
    petName: order.petName ?? order.appointment?.petName ?? null,
    merchantId: order.merchant.id,
    merchantName: order.merchant.name,
    merchantCode: order.merchant.merchantId,
    appointmentId: order.appointment?.id ?? null,
    date: order.appointment ? formatLocalDate(order.appointment.startsAt) : null,
    time: order.appointment ? formatLocalTime(order.appointment.startsAt) : null,
    serviceName: order.appointment?.serviceName ?? null,
    requestedFlavour: order.requestedFlavour ?? null,
    deliveredFlavour: order.status === 'completed' ? order.deliveredFlavour ?? null : null,
    deliveredQuantity: order.status === 'completed' ? order.deliveredQuantity ?? null : null,
    oldContainerSerial: order.oldContainerSerial,
    newContainerSerial: order.newContainerSerial,
    missingContainerNote: order.missingContainerNote,
    paidAt: order.paidAt?.toISOString() ?? null,
    completedAt: order.completedAt?.toISOString() ?? null,
    payments: payments.slice(0, 5).map(payment => ({
      purpose: payment.purpose,
      amount: payment.amount,
      status: isUnresolvedRefillPayment(payment) ? 'pending' : payment.status,
    })),
  };
}
