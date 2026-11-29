/** 換罐計畫價格與狀態（後端唯一真相；前端不可覆寫） */

export const REFILL_PRICES = {
  first: 129,
  exchange: 99,
  extraTopup: 30,
} as const;

/** Display the eligibility condition alongside both server-owned prices. */
export function refillPriceLabel(): string {
  return `首罐 NT$${REFILL_PRICES.first}／帶空罐換罐 NT$${REFILL_PRICES.exchange}`;
}

export const REFILL_ORDER_TYPES = ['first', 'exchange'] as const;
export type RefillOrderType = (typeof REFILL_ORDER_TYPES)[number];

export const REFILL_DELIVERY_MODES = ['exchange', 'first'] as const;
export type RefillDeliveryMode = (typeof REFILL_DELIVERY_MODES)[number];

export const REFILL_ORDER_STATUSES = [
  'draft',
  'payment_pending',
  'paid_waiting_return',
  'old_container_verified',
  'completed',
  'payment_failed',
  'cancelled',
  'expired',
  'awaiting_extra_payment',
] as const;
export type RefillOrderStatus = (typeof REFILL_ORDER_STATUSES)[number];

/** 仍視為「有效未完成」— 同預約不可再建單 */
export const REFILL_ACTIVE_STATUSES: RefillOrderStatus[] = [
  'draft',
  'payment_pending',
  'paid_waiting_return',
  'old_container_verified',
  'awaiting_extra_payment',
];

/** 付款失敗的預購單可重試，取消或到期前仍保留原口味。 */
export const REFILL_STOCK_RESERVATION_STATUSES: RefillOrderStatus[] = [
  ...REFILL_ACTIVE_STATUSES,
  'payment_failed',
];

/** 已付款、等待到店處理 */
export const REFILL_PAID_OPEN_STATUSES: RefillOrderStatus[] = [
  'paid_waiting_return',
  'old_container_verified',
  'awaiting_extra_payment',
];

export const REFILL_EMPTY_JAR_ISSUES = {
  not_brought: '顧客未帶空罐',
  not_eligible: '空罐驗收不符',
} as const;
export type RefillEmptyJarIssue = keyof typeof REFILL_EMPTY_JAR_ISSUES;

export const PAYMENT_PURPOSES = ['refill', 'extra_topup'] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

export const PAYMENT_ORDER_STATUSES = ['pending', 'paid', 'failed'] as const;
export type PaymentOrderStatus = (typeof PAYMENT_ORDER_STATUSES)[number];

export const PAYMENT_PROVIDER_ECPAY = 'ecpay';

export function amountsForOrderType(orderType: RefillOrderType): {
  baseAmount: number;
  extraAmount: number;
  totalAmount: number;
} {
  if (orderType === 'first') {
    return {
      baseAmount: REFILL_PRICES.first,
      extraAmount: 0,
      totalAmount: REFILL_PRICES.first,
    };
  }
  return {
    baseAmount: REFILL_PRICES.exchange,
    extraAmount: 0,
    totalAmount: REFILL_PRICES.exchange,
  };
}

export function amountsAfterExtraTopup(baseExchange: number = REFILL_PRICES.exchange): {
  baseAmount: number;
  extraAmount: number;
  totalAmount: number;
} {
  const base = baseExchange > 0 ? baseExchange : REFILL_PRICES.exchange;
  return {
    baseAmount: base,
    extraAmount: REFILL_PRICES.extraTopup,
    totalAmount: base + REFILL_PRICES.extraTopup,
  };
}

export function refillDeliveryRequiresEmptyJar(input: {
  orderType: string;
  deliveryMode: string;
}): boolean {
  return input.orderType !== 'first' && input.deliveryMode !== 'first';
}
