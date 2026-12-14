export type SettlementSource = 'shopify' | 'line';
export type ReviewableOmsStatus = 'NEW' | 'REVIEW';

export type SettlementOrder = {
  source: SettlementSource;
  store: string;
  sourceOrderId: string;
  currency: 'TWD';
  totalMinor: number;
  omsStatus: ReviewableOmsStatus;
  transportVerified: true;
};

export type SettlementTransaction = {
  transactionId: string;
  kind: 'capture' | 'refund';
  source: SettlementSource;
  store: string;
  sourceOrderId: string;
  amountMinor: number;
  currency: 'TWD';
  status: 'succeeded';
  transportVerified: true;
  parentTransactionId?: string;
};

type IssueCode =
  | 'IDENTITY_FIELD_REJECTED'
  | 'ORDER_INVALID'
  | 'PAYMENT_TRANSACTION_INVALID'
  | 'PAYMENT_TRANSACTION_CONFLICT'
  | 'PAYMENT_ORDER_MISMATCH'
  | 'PAYMENT_PARENT_MISSING'
  | 'PAYMENT_PARENT_NOT_CAPTURE'
  | 'PAYMENT_CAPTURE_EXCEEDS_ORDER'
  | 'PAYMENT_REFUND_EXCEEDS_CAPTURE';

export type SettlementIssue = Readonly<{
  code: IssueCode;
  severity: 'error';
  blocking: true;
  message: string;
  sourceField: string;
  rulesVersion: 'w3-settlement-parent-v1';
}>;

export type SettlementProjection = Readonly<{
  disposition: 'verified' | 'review' | 'invalid';
  omsStatus: ReviewableOmsStatus | null;
  payment: 'unpaid' | 'partial' | 'paid' | 'partially_refunded' | 'refunded' | 'review';
  totals: Readonly<{ capturedMinor: number; refundedMinor: number; netPaidMinor: number }> | null;
  issues: readonly SettlementIssue[];
  fulfillmentAllowed: false;
  points: Readonly<{
    shopping: Readonly<{
      state: 'not_applicable' | 'pending_rule_review' | 'pending_reversal_review' | 'blocked';
      basisMinor: number | null;
      delta: null;
    }>;
    refill: Readonly<{
      state: 'not_projected';
      delta: null;
      reason: 'ORDER_LINES_AND_REFILL_LEDGER_REQUIRED';
    }>;
  }>;
}>;

const RULES_VERSION = 'w3-settlement-parent-v1' as const;
const identityFields = new Set([
  'phone', 'email', 'name', 'customerId', 'lineUserId', 'hqMemberNo', 'memberNo',
]);

const messages: Record<IssueCode, string> = {
  IDENTITY_FIELD_REJECTED: '付款核對不得以姓名、電話、Email 或會員欄位猜測歸戶。',
  ORDER_INVALID: '原通路訂單範圍或金額無法核對。',
  PAYMENT_TRANSACTION_INVALID: '收退款交易不是已驗證且成功的 TWD 整數金額。',
  PAYMENT_TRANSACTION_CONFLICT: '相同交易 ID 出現不同內容。',
  PAYMENT_ORDER_MISMATCH: '交易不屬於同一個原通路訂單。',
  PAYMENT_PARENT_MISSING: '退款缺少可核對的原收款父交易。',
  PAYMENT_PARENT_NOT_CAPTURE: '退款父交易不是成功收款。',
  PAYMENT_CAPTURE_EXCEEDS_ORDER: '累計收款超過訂單應付總額。',
  PAYMENT_REFUND_EXCEEDS_CAPTURE: '累計退款超過對應原收款。',
};

function issue(code: IssueCode, sourceField: string): SettlementIssue {
  return Object.freeze({
    code,
    severity: 'error' as const,
    blocking: true as const,
    message: messages[code],
    sourceField,
    rulesVersion: RULES_VERSION,
  });
}

const cleanText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

function hasIdentityField(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).some((key) => identityFields.has(key));
}

function validOrder(value: unknown): value is SettlementOrder {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const order = value as Record<string, unknown>;
  return (order.source === 'shopify' || order.source === 'line') &&
    cleanText(order.store) && cleanText(order.sourceOrderId) &&
    order.currency === 'TWD' && Number.isSafeInteger(order.totalMinor) &&
    (order.totalMinor as number) > 0 &&
    (order.omsStatus === 'NEW' || order.omsStatus === 'REVIEW') &&
    order.transportVerified === true;
}

function validTransaction(value: unknown): value is SettlementTransaction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const tx = value as Record<string, unknown>;
  return cleanText(tx.transactionId) &&
    (tx.kind === 'capture' || tx.kind === 'refund') &&
    (tx.source === 'shopify' || tx.source === 'line') &&
    cleanText(tx.store) && cleanText(tx.sourceOrderId) &&
    Number.isSafeInteger(tx.amountMinor) && (tx.amountMinor as number) > 0 &&
    tx.currency === 'TWD' && tx.status === 'succeeded' &&
    tx.transportVerified === true &&
    (tx.parentTransactionId === undefined || cleanText(tx.parentTransactionId));
}

function signature(tx: SettlementTransaction): string {
  return JSON.stringify([
    tx.transactionId, tx.kind, tx.source, tx.store, tx.sourceOrderId,
    tx.amountMinor, tx.currency, tx.status, tx.transportVerified,
    tx.parentTransactionId ?? null,
  ]);
}

function emptyPoints(blocked = false): SettlementProjection['points'] {
  return Object.freeze({
    shopping: Object.freeze({
      state: blocked ? 'blocked' as const : 'not_applicable' as const,
      basisMinor: null,
      delta: null,
    }),
    refill: Object.freeze({
      state: 'not_projected' as const,
      delta: null,
      reason: 'ORDER_LINES_AND_REFILL_LEDGER_REQUIRED' as const,
    }),
  });
}

function invalidProjection(order: unknown, issues: SettlementIssue[]): SettlementProjection {
  const omsStatus = validOrder(order) ? order.omsStatus : null;
  return Object.freeze({
    disposition: 'invalid' as const,
    omsStatus,
    payment: 'review' as const,
    totals: null,
    issues: Object.freeze(issues),
    fulfillmentAllowed: false as const,
    points: emptyPoints(true),
  });
}

export function projectSettlementParents(
  order: unknown,
  transactions: readonly unknown[],
): SettlementProjection {
  const issues: SettlementIssue[] = [];
  const transactionList: readonly unknown[] = Array.isArray(transactions) ? transactions : [];
  if (hasIdentityField(order) || transactionList.some(hasIdentityField)) {
    issues.push(issue('IDENTITY_FIELD_REJECTED', 'identity'));
  }
  if (!validOrder(order)) issues.push(issue('ORDER_INVALID', 'order'));
  if (!Array.isArray(transactions)) {
    issues.push(issue('PAYMENT_TRANSACTION_INVALID', 'transactions'));
    return invalidProjection(order, issues);
  }
  if (issues.length) return invalidProjection(order, issues);
  const verifiedOrder = order as SettlementOrder;

  const grouped = new Map<string, SettlementTransaction[]>();
  transactionList.forEach((value, index) => {
    if (!validTransaction(value)) {
      issues.push(issue('PAYMENT_TRANSACTION_INVALID', `transactions.${index}`));
      return;
    }
    const list = grouped.get(value.transactionId) ?? [];
    list.push(value);
    grouped.set(value.transactionId, list);
  });

  const unique = new Map<string, SettlementTransaction>();
  for (const [id, group] of grouped) {
    if (new Set(group.map(signature)).size > 1) {
      issues.push(issue('PAYMENT_TRANSACTION_CONFLICT', `transactions.${id}`));
      continue;
    }
    unique.set(id, group[0]);
  }

  const scoped = new Map<string, SettlementTransaction>();
  for (const [id, tx] of unique) {
    if (tx.source !== verifiedOrder.source || tx.store !== verifiedOrder.store ||
        tx.sourceOrderId !== verifiedOrder.sourceOrderId) {
      issues.push(issue('PAYMENT_ORDER_MISMATCH', `transactions.${id}`));
      continue;
    }
    scoped.set(id, tx);
  }

  const captures = new Map<string, SettlementTransaction>();
  for (const [id, tx] of scoped) {
    if (tx.kind === 'capture') {
      if (tx.parentTransactionId !== undefined) {
        issues.push(issue('PAYMENT_TRANSACTION_INVALID', `transactions.${id}.parentTransactionId`));
      } else {
        captures.set(id, tx);
      }
    }
  }

  const refundsByCapture = new Map<string, number>();
  for (const [id, tx] of scoped) {
    if (tx.kind !== 'refund') continue;
    if (!tx.parentTransactionId) {
      issues.push(issue('PAYMENT_PARENT_MISSING', `transactions.${id}.parentTransactionId`));
      continue;
    }
    const parent = scoped.get(tx.parentTransactionId);
    if (!parent) {
      issues.push(issue('PAYMENT_PARENT_MISSING', `transactions.${id}.parentTransactionId`));
      continue;
    }
    if (parent.kind !== 'capture' || !captures.has(parent.transactionId)) {
      issues.push(issue('PAYMENT_PARENT_NOT_CAPTURE', `transactions.${id}.parentTransactionId`));
      continue;
    }
    refundsByCapture.set(
      parent.transactionId,
      (refundsByCapture.get(parent.transactionId) ?? 0) + tx.amountMinor,
    );
  }

  const capturedMinor = [...captures.values()].reduce((sum, tx) => sum + tx.amountMinor, 0);
  if (capturedMinor > verifiedOrder.totalMinor) {
    issues.push(issue('PAYMENT_CAPTURE_EXCEEDS_ORDER', 'transactions.capture.amountMinor'));
  }
  for (const [captureId, refundedMinor] of refundsByCapture) {
    if (refundedMinor > captures.get(captureId)!.amountMinor) {
      issues.push(issue('PAYMENT_REFUND_EXCEEDS_CAPTURE', 'transactions.refund.amountMinor'));
    }
  }

  if (issues.length) {
    return Object.freeze({
      disposition: 'review' as const,
      omsStatus: verifiedOrder.omsStatus,
      payment: 'review' as const,
      totals: null,
      issues: Object.freeze(issues),
      fulfillmentAllowed: false as const,
      points: emptyPoints(true),
    });
  }

  const refundedMinor = [...refundsByCapture.values()].reduce((sum, amount) => sum + amount, 0);
  const netPaidMinor = capturedMinor - refundedMinor;
  const payment = capturedMinor === 0 ? 'unpaid' as const
    : netPaidMinor === 0 ? 'refunded' as const
    : refundedMinor > 0 ? 'partially_refunded' as const
    : capturedMinor === verifiedOrder.totalMinor ? 'paid' as const
    : 'partial' as const;
  const shoppingState = capturedMinor === 0 ? 'not_applicable' as const
    : netPaidMinor === 0 ? 'pending_reversal_review' as const
    : 'pending_rule_review' as const;

  return Object.freeze({
    disposition: 'verified' as const,
    omsStatus: verifiedOrder.omsStatus,
    payment,
    totals: Object.freeze({ capturedMinor, refundedMinor, netPaidMinor }),
    issues: Object.freeze([]),
    fulfillmentAllowed: false as const,
    points: Object.freeze({
      shopping: Object.freeze({ state: shoppingState, basisMinor: netPaidMinor, delta: null }),
      refill: Object.freeze({
        state: 'not_projected' as const,
        delta: null,
        reason: 'ORDER_LINES_AND_REFILL_LEDGER_REQUIRED' as const,
      }),
    }),
  });
}
