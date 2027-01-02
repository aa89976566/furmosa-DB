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

/** Exact supplier-quote batch only; not a broad brand or free-text match. */
export function isLambwolfPreorderSku(sku: string | null | undefined): boolean {
  return typeof sku === 'string' && /^FM-LW-Q(?:1[0-9]|[234][0-9])$/.test(sku);
}

function planLineShopHandoff(
  order: LineShopPaymentOrder,
  paymentStatus: string,
  now: Date,
  releaseAfterReceipt: boolean,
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
    throw new Error(`LINE 訂單尚缺${missing.join('、')}，不能標記已付款或建立出貨單`);
  }

  // A paid rolling preorder is financially confirmed but cannot create a shipment
  // before the separate verified receipt/release workflow. Hold the entire mixed order.
  if (!releaseAfterReceipt && order.items.some(item => isLambwolfPreorderSku(item.sku))) {
    return { orderData, shipment: null };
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
      notes: releaseAfterReceipt ? 'LINE 預購｜已核實入庫、整筆出貨' : 'LINE 對話購物｜人工轉帳已核帳',
      items: order.items.map(({ productId, productName, sku, quantity, weightGrams, variantKey, unit }) =>
        ({ productId, productName, sku, quantity, weightGrams, variantKey, unit })),
    },
  };
}

/** Payment confirmation never releases a rolling preorder. */
export function planLineShopPaymentHandoff(order: LineShopPaymentOrder, paymentStatus: string, now: Date = new Date()) {
  return planLineShopHandoff(order, paymentStatus, now, false);
}

/** Only call inside the HQ transaction AFTER the verified purchase receipt stock guard. */
export function planLineShopPreorderRelease(order: LineShopPaymentOrder, now: Date = new Date()) {
  if (order.source !== 'line' || order.externalStore !== 'line-chat' || order.paymentStatus !== 'paid' || !order.paidAt
      || !['draft','confirmed'].includes(order.status) || !order.items.some(item => isLambwolfPreorderSku(item.sku))) {
    throw new Error('不是已核帳且待到貨的 LINE Lambwolf 預購訂單');
  }
  return planLineShopHandoff(order, 'paid', now, true);
}
