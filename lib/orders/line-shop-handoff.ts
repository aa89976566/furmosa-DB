import { shipmentCarrierFromOrder } from '@/lib/shipping-policy';

type LineShopShipmentItem = {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  weightGrams: number | null;
  variantKey: string | null;
  unit: string | null;
};

type LineShopPaymentOrder = {
  source: string;
  externalStore: string | null;
  paymentStatus: string;
  paidAt: Date | null;
  status: string;
  shippingMethod: string;
  shippingAddress: string | null;
  cvsBrand: string | null;
  cvsStoreId: string | null;
  cvsStoreName: string | null;
  customerId: string | null;
  customer: { name: string | null; phone: string | null } | null;
  note: string | null;
  items: LineShopShipmentItem[];
  shipments: Array<{ status: string }>;
};

export type LineShopFinancialEventPlan =
  | { kind: 'payment_confirmed'; occurredAt: Date }
  | { kind: 'reversal'; occurredAt: Date };

export function planLineShopFinancialEvent(
  order: Pick<LineShopPaymentOrder, 'source' | 'paymentStatus' | 'paidAt'>,
  paymentStatus: string,
  now: Date = new Date(),
): LineShopFinancialEventPlan | null {
  if (order.source !== 'line') return null;
  if (order.paymentStatus === 'paid' && paymentStatus === 'refunded') {
    return { kind: 'reversal', occurredAt: now };
  }
  if (order.paymentStatus !== 'paid' && paymentStatus === 'paid' && order.paidAt === null) {
    return { kind: 'payment_confirmed', occurredAt: now };
  }
  return null;
}

export type LineShopShipmentPlan = {
  type: 'customer_order';
  status: 'pending';
  customerId: string | null;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  carrier: string;
  notes: string;
  items: LineShopShipmentItem[];
};

export class LineShopDeliveryIncomplete extends Error {}

/** Preserve existing transfer evidence while replacing HQ-edited recipient fields. */
export function updateLineShopRecipientNote(original: string | null, note: string | null, name: string, phone: string | null) {
  const clean = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
  const receipt = /^(?:轉帳末五碼：\d{5}|顧客已回報，待人工核帳)$/;
  const lines = (note ?? '').split(/\r?\n/).filter(line => !/^(?:收件人|手機)：/.test(line) && !receipt.test(line));
  const evidence = (original ?? '').split(/\r?\n/).filter(line => receipt.test(line));
  return [`收件人：${clean(name)}`, `手機：${clean(phone ?? '')}`, ...lines, ...evidence].join('\n').trimEnd();
}

function labelledValue(note: string | null, label: string) {
  if (!note) return null;
  const prefix = `${label}：`;
  const line = note.split(/\r?\n/).find((entry) => entry.startsWith(prefix));
  const value = line?.slice(prefix.length).trim();
  return value || null;
}

export function readLineShopRecipientFromNote(note: string | null) {
  const rawPhone = labelledValue(note, '手機');
  const phone = rawPhone?.replace(/[\s()-]/g, '') ?? null;
  return {
    name: labelledValue(note, '收件人'),
    phone: phone && /^09\d{8}$/.test(phone) ? phone : null,
  };
}

export function lineShopShipmentRepair(order: LineShopPaymentOrder & {
  archivedAt: Date | null; deletedAt: Date | null; omsStatus: string | null;
  shippedAt: Date | null; fulfillmentStatus: string; total: number;
  lineShopPayment: { amount: number; status: string; paidAt: Date | null; providerTradeNo: string | null } | null;
}) {
  if (order.source !== 'line' || order.externalStore !== 'line-chat' || order.omsStatus ||
      order.archivedAt || order.deletedAt || order.shippedAt || order.fulfillmentStatus !== 'pending' ||
      !['draft', 'confirmed'].includes(order.status) || order.shipments.length ||
      order.paymentStatus !== 'paid') return null;
  const payment = order.lineShopPayment;
  if (!order.paidAt || !Number.isSafeInteger(order.total) || order.total < 1 ||
      (payment && (payment.amount !== order.total || (payment.status !== 'transfer' &&
       !(payment.status === 'paid' && payment.providerTradeNo && payment.paidAt))))) return 'review';
  try {
    planLineShopPaymentHandoff(order, 'paid');
    return 'ready';
  } catch (error) {
    if (error instanceof LineShopDeliveryIncomplete) return 'incomplete';
    throw error;
  }
}

export function planLineShopPaymentHandoff(
  order: LineShopPaymentOrder,
  paymentStatus: string,
  now: Date = new Date(),
): {
  orderData: { paymentStatus: string; status?: 'confirmed'; paidAt?: Date };
  shipment: LineShopShipmentPlan | null;
} {
  const isLineShop = order.source === 'line' && order.externalStore === 'line-chat';
  const isFirstConfirmedLinePayment = order.source === 'line'
    && order.paymentStatus !== 'paid'
    && paymentStatus === 'paid'
    && order.paidAt === null;
  const paymentData = isFirstConfirmedLinePayment
    ? { paymentStatus, paidAt: now }
    : { paymentStatus };
  if (!isLineShop || paymentStatus !== 'paid') {
    return { orderData: paymentData, shipment: null };
  }

  const orderData = { ...paymentData, status: 'confirmed' as const };
  if (order.shipments.some((shipment) => shipment.status !== 'cancelled')) {
    return { orderData, shipment: null };
  }

  const fromNote = readLineShopRecipientFromNote(order.note);
  const recipientName = fromNote.name || order.customer?.name?.trim() || null;
  const recipientPhone = fromNote.phone || order.customer?.phone?.trim() || null;
  const recipientAddress = order.shippingAddress?.trim() || null;
  const missing = [
    ...(!recipientName || !recipientPhone ? ['收件人姓名、手機'] : []),
    ...(!recipientAddress ? ['收件地址或門市'] : []),
    ...(order.items.length === 0 ? ['商品明細'] : []),
  ];
  if (!recipientName || !recipientPhone || !recipientAddress || order.items.length === 0) {
    throw new LineShopDeliveryIncomplete(`LINE 訂單尚缺${missing.join('、')}，請先補齊出貨資料`);
  }

  return {
    orderData,
    shipment: {
      type: 'customer_order',
      status: 'pending',
      customerId: order.customerId,
      recipientName,
      recipientPhone,
      recipientAddress,
      carrier: shipmentCarrierFromOrder({
        shippingMethod: order.shippingMethod,
        cvsBrand: order.cvsBrand,
      }),
      notes: 'LINE 對話購物｜人工轉帳已核帳',
      items: order.items.map((item) => ({ ...item })),
    },
  };
}
