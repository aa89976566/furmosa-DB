import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { resolveCouponStoreForMerchant } from '@/lib/coupons/merchant-store-access';
import { getRefillPlanSettings } from '@/lib/jar-exchange/refill-flavours';
import { listMerchantRefillOrders } from '@/lib/refill/merchant';

export type MerchantRefillTransaction = {
  id: string;
  refillOrderId?: string;
  occurredAt: string;
  occurredAtLabel: string;
  customerName: string;
  petName: string | null;
  codeMasked: string;
  productName: string;
  points: number;
};

export type MerchantRefillDashboard = {
  storeReady: boolean;
  storeName: string;
  plan: {
    pointsPerJar: number;
    pointsForDiscount: number;
    discountAmount: number;
    exchangePrice: number;
    flavourUpdateNote: string;
  };
  summary: {
    today: number;
    thisMonth: number;
    last30Days: number;
    availableStock: number;
    todayLabel: string;
    monthLabel: string;
    updatedAtLabel: string;
  };
  inventory: Array<{
    id: string;
    flavourId: string;
    name: string;
    weightGrams: number;
    quantity: number;
    isAvailable: boolean;
  }>;
  pendingOrders: Awaited<ReturnType<typeof listMerchantRefillOrders>>;
  transactions: MerchantRefillTransaction[];
};

export type MerchantRefillOrderDetail = {
  id: string;
  status: string;
  customerName: string;
  petName: string | null;
  orderType: string;
  deliveryMode: string;
  totalAmount: number;
  paidAt: string | null;
  completedAt: string | null;
  createdAt: string;
  requestedItem: {
    name: string;
    weightGrams: number;
  } | null;
  deliveredItem: {
    name: string;
    weightGrams: number;
    quantity: number;
  } | null;
};

export async function loadMerchantRefillOrderDetail(
  merchantId: string,
  orderId: string,
): Promise<MerchantRefillOrderDetail | null> {
  const order = await prisma.refillOrder.findFirst({
    where: { id: orderId, merchantId },
    select: {
      id: true,
      status: true,
      orderType: true,
      deliveryMode: true,
      totalAmount: true,
      paidAt: true,
      completedAt: true,
      createdAt: true,
      petName: true,
      deliveredQuantity: true,
      customer: { select: { name: true } },
      appointment: { select: { petName: true } },
      requestedFlavour: { select: { name: true, weightGrams: true } },
      deliveredFlavour: { select: { name: true, weightGrams: true } },
      payments: {
        where: { status: 'paid' },
        orderBy: { paidAt: 'desc' },
        select: { paidAt: true },
        take: 1,
      },
    },
  });
  if (!order) return null;

  return {
    id: order.id,
    status: order.status,
    customerName: order.customer.name,
    petName: order.petName ?? order.appointment?.petName ?? null,
    orderType: order.orderType,
    deliveryMode: order.deliveryMode,
    totalAmount: order.totalAmount,
    paidAt: (order.paidAt ?? order.payments[0]?.paidAt)?.toISOString() ?? null,
    completedAt: order.completedAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    requestedItem: order.requestedFlavour,
    deliveredItem:
      order.deliveredFlavour && order.deliveredQuantity
        ? {
            name: order.deliveredFlavour.name,
            weightGrams: order.deliveredFlavour.weightGrams,
            quantity: order.deliveredQuantity,
          }
        : null,
  };
}

export function maskJarCode(code: string): string {
  return `•••• ${code.slice(-4)}`;
}

function taipeiDateKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function taipeiMonthKey(date: Date): string {
  return taipeiDateKey(date).slice(0, 7);
}

function taipeiDateTimeLabel(date: Date): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function buildTaipeiRefillSummaryRange(now: Date = new Date()) {
  const todayKey = taipeiDateKey(now);
  const monthKey = taipeiMonthKey(now);
  return {
    todayStartedAt: new Date(`${todayKey}T00:00:00+08:00`),
    monthStartedAt: new Date(`${monthKey}-01T00:00:00+08:00`),
    last30DaysStartedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
    todayLabel: new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      month: '2-digit',
      day: '2-digit',
    }).format(now),
    monthLabel: new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei',
      month: 'numeric',
    }).format(now),
    updatedAtLabel: taipeiDateTimeLabel(now),
  };
}

export async function loadMerchantRefillDashboard(
  merchantId: string,
): Promise<MerchantRefillDashboard> {
  const [storeAccess, settings] = await Promise.all([
    resolveCouponStoreForMerchant(merchantId),
    getRefillPlanSettings(),
  ]);
  const empty: MerchantRefillDashboard = {
    storeReady: false,
    storeName: '',
    plan: {
      pointsPerJar: settings.pointsPerJar,
      pointsForDiscount: settings.pointsForDiscount,
      discountAmount: settings.discountAmount,
      exchangePrice: settings.exchangePrice,
      flavourUpdateNote: settings.flavourUpdateNote,
    },
    summary: {
      today: 0,
      thisMonth: 0,
      last30Days: 0,
      availableStock: 0,
      todayLabel: '',
      monthLabel: '',
      updatedAtLabel: '',
    },
    inventory: [],
    pendingOrders: [],
    transactions: [],
  };
  if (!storeAccess) return empty;

  const store = await prisma.store.findUnique({
    where: { slug: storeAccess.storeSlug },
    select: { id: true, slug: true, name: true },
  });
  if (!store) return { ...empty, storeName: storeAccess.storeName };

  // 店家可見性只採實際發出／回收店家。會員開戶或綁定店家不能推定
  // 交易發生地，否則會把跨店領取的序號錯列到原開戶店。
  const where: Prisma.JarCodeWhereInput = {
    status: 'used',
    redeemedAt: { not: null },
    OR: [
      { returnedMerchantId: merchantId },
      { issuedMerchantId: merchantId },
    ],
  };
  const now = new Date();
  const range = buildTaipeiRefillSummaryRange(now);

  const [stocks, codes, todayCount, monthCount, last30DaysCount, orders] = await Promise.all([
    prisma.merchantRefillStock.findMany({
      where: { storeId: store.id },
      orderBy: [{ isAvailable: 'desc' }, { flavour: { sortOrder: 'asc' } }],
      select: {
        id: true,
        flavourId: true,
        quantity: true,
        isAvailable: true,
        flavour: { select: { name: true, weightGrams: true } },
      },
    }),
    prisma.jarCode.findMany({
      where,
      orderBy: { redeemedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        code: true,
        productSku: true,
        pointValue: true,
        issuedMerchantId: true,
        redeemedByCustomerId: true,
        redeemedAt: true,
        redeemedByCustomer: { select: { name: true, petName: true } },
      },
    }),
    prisma.jarCode.count({
      where: { AND: [where, { redeemedAt: { gte: range.todayStartedAt } }] },
    }),
    prisma.jarCode.count({
      where: { AND: [where, { redeemedAt: { gte: range.monthStartedAt } }] },
    }),
    prisma.jarCode.count({
      where: { AND: [where, { redeemedAt: { gte: range.last30DaysStartedAt } }] },
    }),
    listMerchantRefillOrders(merchantId, 'paid_open'),
  ]);

  const skus = [...new Set(codes.map((row) => row.productSku).filter(Boolean))] as string[];
  // Only link jars actually handed out by this shop. A returned jar alone
  // does not give the receiving store access to the original preorder.
  const issuedCodes = codes.filter(row => row.issuedMerchantId === merchantId && row.redeemedByCustomerId)
    .map(row => row.code);
  const [products, deliveries] = await Promise.all([
    skus.length ? prisma.product.findMany({
        where: { sku: { in: skus } },
        select: { sku: true, name: true },
      }) : [],
    issuedCodes.length ? prisma.refillOrder.findMany({
      where: { merchantId, status: 'completed', newContainerSerial: { in: issuedCodes } },
      select: {
        id: true, customerId: true, newContainerSerial: true, deliveredFlavour: { select: { name: true } },
      },
    }) : [],
  ]);
  const bySerial = new Map<string, (typeof deliveries)[number] | null>();
  for (const delivery of deliveries) {
    const serial = delivery.newContainerSerial;
    if (serial) bySerial.set(serial, bySerial.has(serial) ? null : delivery);
  }
  const productNames = new Map(products.map((product) => [product.sku, product.name]));
  return {
    storeReady: true,
    storeName: store.name,
    plan: empty.plan,
    summary: {
      today: todayCount,
      thisMonth: monthCount,
      last30Days: last30DaysCount,
      availableStock: stocks
        .filter((stock) => stock.isAvailable)
        .reduce((sum, stock) => sum + stock.quantity, 0),
      todayLabel: range.todayLabel,
      monthLabel: range.monthLabel,
      updatedAtLabel: range.updatedAtLabel,
    },
    inventory: stocks.map((stock) => ({
      id: stock.id,
      flavourId: stock.flavourId,
      name: stock.flavour.name,
      weightGrams: stock.flavour.weightGrams,
      quantity: stock.quantity,
      isAvailable: stock.isAvailable,
    })),
    pendingOrders: orders.filter((order) => order.paid),
    transactions: codes.map((row) => {
      const delivery = bySerial.get(row.code);
      const pickup = delivery && delivery.customerId === row.redeemedByCustomerId ? delivery : null;
      return {
        id: row.id,
        refillOrderId: pickup?.id,
        occurredAt: row.redeemedAt!.toISOString(),
        occurredAtLabel: taipeiDateTimeLabel(row.redeemedAt!),
        customerName: row.redeemedByCustomer?.name ?? 'LINE 會員',
        petName: row.redeemedByCustomer?.petName ?? null,
        codeMasked: maskJarCode(row.code),
        productName: pickup?.deliveredFlavour?.name ??
          (row.productSku ? productNames.get(row.productSku) ?? row.productSku : '換罐序號'),
        points: row.pointValue,
      };
    }),
  };
}
