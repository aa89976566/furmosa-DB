import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  classifyCouponReversal,
  classifyCouponSubsidy,
  classifyPaymentOrder,
  classifyRestockCost,
  classifyUnpaidRefill,
  filterLedgerEntries,
  fundDirectionLabel,
  groupRefillReconciliations,
  isIncludedInSettlement,
  netSettlement,
  paymentCollectorLabel,
  settlementStatusLabel,
  summarizeStoreLedger,
  summarizeRefillActivity,
  toLedgerEntryView,
  txnTypeLabel,
  type LedgerEntry,
  type PaidPaymentSource,
} from '@/lib/pos/store-ledger';
import {
  DuplicateSettlementError,
  allowedPaymentMethods,
  buildSettlementSnapshot,
  persistStoreSettlement,
  runSettlementTransaction,
  selectSettlementItems,
} from '@/lib/pos/store-settlement';
import {
  SETTLEMENT_WRITE_FLAG_ENV,
  buildSettlementDraft,
} from '@/lib/settlements/write-settlement';

const STORE = 'store-paopao';
const at = (stamp: string) => new Date(`${stamp}+08:00`);

function refillPayment(overrides: Partial<PaidPaymentSource> = {}): PaidPaymentSource {
  return {
    id: 'pay-99',
    purpose: 'refill',
    status: 'paid',
    amount: 99,
    provider: 'ecpay',
    paidAt: at('2024-05-20T14:32:00'),
    createdAt: at('2024-05-20T14:30:00'),
    refillOrderId: 'refill-12',
    refillDisplay: 'RFP-240428-0012',
    refillOrderType: 'exchange',
    customerId: 'cust-wang',
    customerName: '王小姐',
    jarSerial: '38124491',
    storeId: STORE,
    ...overrides,
  };
}

function samplePeriod() {
  return {
    storeId: STORE,
    periodStart: at('2024-05-01T00:00:00'),
    periodEnd: at('2024-05-20T23:59:59.999'),
  };
}

describe('store ledger classification', () => {
  it('摘要分開線上實收、未鎖代收及無預購編號的折價券，混合單價不套第一筆', () => {
    const fee = (id: string, amount: number, extra: Partial<PaidPaymentSource> = {}) =>
      classifyPaymentOrder(refillPayment({ id, amount, refillOrderId: id, ...extra }))!;
    const coupon = (id: string, amount: number, locked = false) => classifyCouponSubsidy({
      id, customerId: 'member', customerName: '合成會員', couponId: id, couponCode: 'CI-' + id,
      relatedRefillOrderId: null, relatedRefillDisplay: null, storeId: STORE, discountAmount: amount,
      redeemedAt: at('2032-01-31T23:59:59'), settlementStatus: locked ? 'EXCLUDED' : 'UNSETTLED',
    });
    const report = summarizeRefillActivity([
      fee('first', 129, { refillOrderType: 'first' }), fee('exchange', 99),
      fee('pending', 129, { status: 'pending', paidAt: null }),
      fee('review', 129, { status: 'duplicate_paid' }),
      fee('online', 30, { purpose: 'extra_topup' }),
      fee('cash', 30, { purpose: 'extra_topup', provider: 'cash' }),
      fee('locked', 30, { purpose: 'extra_topup', provider: 'cash', settlementStatus: 'EXCLUDED' }),
      coupon('a', 200), coupon('b', 250), coupon('c', 250, true),
    ].map(toLedgerEntryView));
    assert.deepEqual(report.lines.map(row => [row.unit, row.count, row.furmosa, row.store]), [
      ['多種金額', 2, 228, 0], ['NT$30', 1, 30, 0], ['NT$30', 1, 0, 30], ['多種金額', 2, 0, 450],
    ]);
    assert.deepEqual([report.online, report.collection, report.subsidy], [258, 30, 450]);
  });
  it('does not put online refill NT$99 into store payables', () => {
    const entry = classifyPaymentOrder(refillPayment())!;
    assert.equal(txnTypeLabel(entry.transactionType), '換罐費');
    assert.equal(entry.amount, 99);
    assert.equal(entry.paymentCollector, 'FURMOSA');
    assert.equal(entry.fundDirection, 'NO_SETTLEMENT');
    assert.equal(isIncludedInSettlement(entry), false);
    assert.equal(fundDirectionLabel(entry), '匠寵已收');
    assert.equal(settlementStatusLabel(entry), '已入帳');
    const summary = summarizeStoreLedger([entry]);
    assert.equal(summary.storeOwesFurmosa, 0);
    assert.equal(summary.furmosaOwesStore, 0);
  });

  it('keeps online extra NT$30 out of store payables, but cash extra in', () => {
    const online = classifyPaymentOrder(
      refillPayment({
        id: 'pay-30-online',
        purpose: 'extra_topup',
        amount: 30,
        provider: 'ecpay',
      }),
    )!;
    assert.equal(txnTypeLabel(online.transactionType), '補差額');
    assert.equal(online.fundDirection, 'NO_SETTLEMENT');
    assert.equal(isIncludedInSettlement(online), false);
    assert.equal(summarizeStoreLedger([online]).storeOwesFurmosa, 0);

    const cash = classifyPaymentOrder(
      refillPayment({
        id: 'pay-30-cash',
        purpose: 'extra_topup',
        amount: 30,
        provider: 'cash',
      }),
    )!;
    assert.equal(cash.paymentCollector, 'STORE');
    assert.equal(cash.fundDirection, 'STORE_TO_FURMOSA');
    assert.equal(isIncludedInSettlement(cash), true);
    assert.equal(summarizeStoreLedger([cash]).storeOwesFurmosa, 30);
    assert.equal(summarizeStoreLedger([cash]).storeCollections, 30);
  });

  it('puts 10-point coupon NT$200 into furmosa payables with coupon trace', () => {
    const entry = classifyCouponSubsidy({
      id: 'cpn-1',
      customerId: 'cust-wang',
      customerName: '王小姐',
      couponId: 'coupon-row-1',
      couponCode: 'PT10-200',
      discountAmount: 200,
      relatedRefillOrderId: 'refill-12',
      relatedRefillDisplay: 'RFP-240428-0012',
      storeId: STORE,
      redeemedAt: at('2024-05-19T15:00:00'),
    });
    assert.equal(txnTypeLabel(entry.transactionType), '優惠券補貼');
    assert.equal(entry.paymentCollector, 'NONE');
    assert.equal(entry.fundDirection, 'FURMOSA_TO_STORE');
    assert.equal(entry.amount, 200);
    assert.equal(entry.customerId, 'cust-wang');
    assert.equal(entry.couponCode, 'PT10-200');
    assert.equal(entry.relatedOrderId, 'refill-12');
    assert.equal(summarizeStoreLedger([entry]).furmosaOwesStore, 200);
    assert.equal(summarizeStoreLedger([entry]).couponSubsidy, 200);
    const view = toLedgerEntryView(entry);
    assert.equal(view.customerName, '王小姐');
    assert.equal(view.couponCode, 'PT10-200');
    assert.equal(view.relatedOrderDisplay, 'RFP-240428-0012');
    assert.equal(view.typeLabel, '優惠券補貼');
    assert.equal(view.amountLabel, '+NT$200');
    assert.equal(view.fundDirectionLabel, '匠寵應付店家');
  });

  it('puts restock NT$3,450 into store payables', () => {
    const entry = classifyRestockCost({
      id: 'restock-1',
      occurredAt: at('2024-05-19T11:15:00'),
      amount: 3450,
      relatedOrderId: 'po-1',
      relatedOrderDisplay: 'PO-240519-003',
      storeId: STORE,
      content: '補貨單 PO-240519-003',
    });
    assert.equal(txnTypeLabel(entry.transactionType), '進貨款');
    assert.equal(entry.fundDirection, 'STORE_TO_FURMOSA');
    assert.equal(summarizeStoreLedger([entry]).storeOwesFurmosa, 3450);
    assert.equal(summarizeStoreLedger([entry]).restockCost, 3450);
  });

  it('excludes unpaid, failed, and cancelled payments from netting', () => {
    const unpaid = classifyUnpaidRefill({
      id: 'refill-unpaid',
      createdAt: at('2024-05-18T10:00:00'),
      amount: 99,
      refillDisplay: 'RFP-240518-0001',
      customerId: 'cust-li',
      customerName: '李先生',
      jarSerial: null,
      storeId: STORE,
      paymentStatus: 'pending',
    });
    const failed = classifyPaymentOrder(
      refillPayment({ id: 'pay-fail', status: 'failed', paidAt: null, amount: 99 }),
    )!;
    assert.equal(unpaid.settlementStatus, 'EXCLUDED');
    assert.equal(settlementStatusLabel(unpaid), '暫不列入結算');
    assert.equal(isIncludedInSettlement(unpaid), false);
    assert.equal(isIncludedInSettlement(failed), false);
    const summary = summarizeStoreLedger([unpaid, failed]);
    assert.equal(summary.storeOwesFurmosa, 0);
    assert.equal(summary.furmosaOwesStore, 0);
    assert.equal(summary.netAmount, 0);
  });

  it('flags duplicate and late payments without showing a receipt or a second collection', () => {
    for (const source of [
      refillPayment({ status: 'duplicate_paid' }),
      refillPayment({ status: 'failed', paidAt: null, reviewRequired: true }),
      refillPayment({ status: 'paid', reviewRequired: true }),
      refillPayment({ purpose: 'extra_topup', amount: 30, status: 'duplicate_paid' }),
    ]) {
      const entry = classifyPaymentOrder(source)!;
      const view = toLedgerEntryView(entry);
      assert.equal(view.statusLabel, '付款待核對');
      assert.equal(view.statusTone, 'alert');
      assert.equal(view.fundDirectionLabel, '請勿再收款');
      assert.equal(view.remark, '付款待核對，請勿再收款');
      assert.equal(view.amountLabel, `NT$${source.amount}`);
      assert.equal(view.amount, source.amount);
      assert.doesNotMatch(view.typeLabel, /收入|代收/);
      assert.equal(paymentCollectorLabel(entry), '付款待核對');
      assert.equal(view.included, false);
      assert.equal(filterLedgerEntries([entry], { query: '待核對' }).length, 1);
      const [row] = groupRefillReconciliations([entry]);
      assert.equal(row?.settlementLabel, view.remark);
      assert.equal(row?.unpaid, false);
      assert.equal(row?.refillFee, null);
      assert.equal(row?.surcharge, null);
      assert.equal(row?.storeCollected, 0);
      assert.equal(summarizeStoreLedger([entry]).netAmount, 0);
    }
  });

  it('keeps failed, pending and cancelled attempts out of receipt totals, including topups', () => {
    for (const status of ['failed', 'pending', 'cancelled']) {
      const fee = classifyPaymentOrder(refillPayment({ status, paidAt: null }))!;
      const extra = classifyPaymentOrder(refillPayment({
        id: 'attempt-30', purpose: 'extra_topup', amount: 30, status, paidAt: null,
      }))!;
      for (const entry of [fee, extra]) {
        const view = toLedgerEntryView(entry);
        assert.equal(view.statusLabel, '暫不列入結算');
        assert.equal(view.included, false);
        assert.doesNotMatch(view.amountLabel, /^\+/);
        assert.doesNotMatch(view.fundDirectionLabel, /已收|待核對/);
        assert.doesNotMatch(paymentCollectorLabel(entry), /已收/);
      }
      const [row] = groupRefillReconciliations([fee, extra]);
      assert.equal(row?.refillFee, null);
      assert.equal(row?.surcharge, null);
      assert.equal(row?.unpaid, true);
      const [missing] = groupRefillReconciliations([classifyPaymentOrder(refillPayment())!, extra]);
      assert.equal(missing?.refillFee, 99);
      assert.equal(missing?.surcharge, null);
      assert.match(missing!.settlementLabel, /補差額/);
    }
  });

  it('counts valid NT$99 and NT$30 once each in either order and preserves the separate review', () => {
    const fee = classifyPaymentOrder(refillPayment())!;
    const extra = classifyPaymentOrder(refillPayment({
      id: 'extra', purpose: 'extra_topup', amount: 30,
    }))!;
    const attempts = [
      classifyPaymentOrder(refillPayment({ id: 'duplicate', status: 'duplicate_paid' }))!,
      classifyPaymentOrder(refillPayment({ id: 'failed', status: 'failed', paidAt: null }))!,
      classifyPaymentOrder(refillPayment({
        id: 'late', status: 'failed', paidAt: null, reviewRequired: true, purpose: 'extra_topup', amount: 30,
      }))!,
    ];
    for (const entries of [[...attempts, fee, extra], [extra, fee, ...attempts]]) {
      const rows = groupRefillReconciliations(entries);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.refillFee, 99);
      assert.equal(rows[0]?.surcharge, 30);
      assert.equal(rows[0]?.refillFeeCollectorLabel, '匠寵已收');
      assert.equal(rows[0]?.surchargeCollectorLabel, '匠寵已收');
      assert.equal(rows[0]?.storeCollected, 0);
      assert.equal(rows[0]?.unpaid, false);
      assert.equal(rows[0]?.settlementLabel, '付款待核對，請勿再收款');
      assert.equal(entries.map(toLedgerEntryView).filter((row) => row.statusLabel === '已入帳').length, 2);
      assert.deepEqual(summarizeStoreLedger(entries), summarizeStoreLedger([fee, extra]));
    }
  });

  it('keeps a confirmed first jar visible after a failed attempt and a stale unpaid row', () => {
    const source = refillPayment({ amount: 129, refillOrderType: 'first' });
    const first = classifyPaymentOrder(source)!;
    const failed = classifyPaymentOrder({ ...source, id: 'failed', status: 'failed', paidAt: null })!;
    const stale = classifyUnpaidRefill({ ...source, id: source.refillOrderId, paymentStatus: 'failed' });
    const review = classifyPaymentOrder({ ...source, id: 'late', status: 'failed', paidAt: null, reviewRequired: true })!;
    assert.deepEqual(groupRefillReconciliations([failed, stale, first]), groupRefillReconciliations([first]));
    const [row] = groupRefillReconciliations([stale, review]);
    assert.equal(row?.settlementLabel, '付款待核對，請勿再收款');
    assert.equal(row?.refillFee, null);
    assert.equal(row?.unpaid, false);
  });

  it('nets either direction and does not hardcode store always paying', () => {
    const storeOwes = summarizeStoreLedger([
      classifyRestockCost({
        id: 'r1',
        occurredAt: at('2024-05-01T00:00:00'),
        amount: 3840,
        relatedOrderId: 'po',
        relatedOrderDisplay: 'PO-1',
        storeId: STORE,
        content: '進貨',
      }),
      classifyCouponSubsidy({
        id: 'c1',
        customerId: 'cust',
        customerName: '王小姐',
        couponId: 'c1',
        couponCode: 'A',
        discountAmount: 900,
        relatedRefillOrderId: null,
        relatedRefillDisplay: null,
        storeId: STORE,
        redeemedAt: at('2024-05-02T00:00:00'),
      }),
    ]);
    assert.equal(storeOwes.storeOwesFurmosa, 3840);
    assert.equal(storeOwes.furmosaOwesStore, 900);
    assert.equal(storeOwes.netAmount, 2940);
    assert.equal(storeOwes.payer, 'STORE');
    assert.equal(storeOwes.receiver, 'FURMOSA');
    assert.equal(storeOwes.resultLabel, '店家應匯給匠寵');

    const furmosaOwes = netSettlement(900, 2140);
    assert.equal(furmosaOwes.payer, 'FURMOSA');
    assert.equal(furmosaOwes.receiver, 'STORE');
    assert.equal(furmosaOwes.absoluteAmount, 1240);
    assert.equal(furmosaOwes.resultLabel, '匠寵應匯給店家');
    assert.deepEqual(allowedPaymentMethods('FURMOSA'), ['FURMOSA_TO_STORE_TRANSFER']);
    assert.ok(!allowedPaymentMethods('FURMOSA').includes('BANK_TRANSFER'));

    const even = netSettlement(0, 0);
    assert.equal(even.resultLabel, '本期無需付款');
  });

  it('keeps settled amount out of current netting', () => {
    const summary = summarizeStoreLedger(
      [
        classifyRestockCost({
          id: 'r1',
          occurredAt: at('2024-05-01T00:00:00'),
          amount: 100,
          relatedOrderId: 'po',
          relatedOrderDisplay: 'PO-1',
          storeId: STORE,
          content: '進貨',
        }),
      ],
      13330,
    );
    assert.equal(summary.settledAmount, 13330);
    assert.equal(summary.storeOwesFurmosa, 100);
    assert.equal(summary.netAmount, 100);
  });

  it('creates an independent reversal instead of deleting the original coupon entry', () => {
    const original = classifyCouponSubsidy({
      id: 'cpn-1',
      customerId: 'cust-wang',
      customerName: '王小姐',
      couponId: 'coupon-row-1',
      couponCode: 'PT10-200',
      discountAmount: 200,
      relatedRefillOrderId: 'refill-12',
      relatedRefillDisplay: 'RFP-240428-0012',
      storeId: STORE,
      redeemedAt: at('2024-05-19T15:00:00'),
    });
    const reversal = classifyCouponReversal({
      id: 'cpn-1',
      customerId: 'cust-wang',
      customerName: '王小姐',
      couponId: 'coupon-row-1',
      couponCode: 'PT10-200',
      discountAmount: 200,
      relatedRefillOrderId: 'refill-12',
      relatedRefillDisplay: 'RFP-240428-0012',
      storeId: STORE,
      redeemedAt: at('2024-05-19T15:00:00'),
      reversedAt: at('2024-05-21T10:00:00'),
    });
    assert.equal(txnTypeLabel(reversal.transactionType), '優惠券補貼沖銷');
    assert.equal(summarizeStoreLedger([original, reversal]).furmosaOwesStore, 0);
  });

  it('filters by order id, serial, and customer', () => {
    const entries = [
      classifyPaymentOrder(refillPayment())!,
      classifyRestockCost({
        id: 'r1',
        occurredAt: at('2024-05-19T11:15:00'),
        amount: 3450,
        relatedOrderId: 'po-1',
        relatedOrderDisplay: 'PO-240519-003',
        storeId: STORE,
        content: '補貨單 PO-240519-003',
      }),
    ];
    assert.equal(filterLedgerEntries(entries, { query: '38124491' }).length, 1);
    assert.equal(filterLedgerEntries(entries, { query: '王小姐' }).length, 1);
    assert.equal(filterLedgerEntries(entries, { query: 'PO-240519-003' }).length, 1);
    assert.equal(filterLedgerEntries(entries, { query: 'RFP-240428-0012' }).length, 1);
  });

  it('groups refill money on one reconciliation row', () => {
    const rows = groupRefillReconciliations([
      classifyPaymentOrder(refillPayment())!,
      classifyPaymentOrder(
        refillPayment({
          id: 'pay-30',
          purpose: 'extra_topup',
          amount: 30,
          provider: 'cash',
        }),
      )!,
      classifyCouponSubsidy({
        id: 'cpn-1',
        customerId: 'cust-wang',
        customerName: '王小姐',
        couponId: 'c1',
        couponCode: 'PT10-200',
        discountAmount: 200,
        relatedRefillOrderId: 'refill-12',
        relatedRefillDisplay: 'RFP-240428-0012',
        storeId: STORE,
        redeemedAt: at('2024-05-19T15:00:00'),
      }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.refillFee, 99);
    assert.equal(rows[0]?.surcharge, 30);
    assert.equal(rows[0]?.coupon, 200);
    assert.equal(rows[0]?.storeCollected, 30);
    assert.equal(rows[0]?.furmosaSubsidy, 200);
  });
});

describe('store settlement snapshot and atomic persist', () => {
  function periodEntries(): LedgerEntry[] {
    return [
      classifyPaymentOrder(refillPayment())!,
      classifyPaymentOrder(
        refillPayment({
          id: 'pay-30',
          purpose: 'extra_topup',
          amount: 30,
          provider: 'cash',
        }),
      )!,
      classifyCouponSubsidy({
        id: 'cpn-1',
        customerId: 'cust-wang',
        customerName: '王小姐',
        couponId: 'c1',
        couponCode: 'PT10-200',
        discountAmount: 200,
        relatedRefillOrderId: 'refill-12',
        relatedRefillDisplay: 'RFP-240428-0012',
        storeId: STORE,
        redeemedAt: at('2024-05-19T15:00:00'),
      }),
      classifyRestockCost({
        id: 'r1',
        occurredAt: at('2024-05-19T11:15:00'),
        amount: 3450,
        relatedOrderId: 'po-1',
        relatedOrderDisplay: 'PO-240519-003',
        storeId: STORE,
        content: '補貨單 PO-240519-003',
      }),
    ];
  }

  it('snapshots gross, payables, net, payer, receiver, and source ids', () => {
    const snapshot = buildSettlementSnapshot({
      ...samplePeriod(),
      entries: periodEntries(),
      paymentMethod: 'BANK_TRANSFER',
    });
    assert.equal(snapshot.storePayable, 3480);
    assert.equal(snapshot.furmosaPayable, 200);
    assert.equal(snapshot.netAmount, 3280);
    assert.equal(snapshot.payer, 'STORE');
    assert.equal(snapshot.receiver, 'FURMOSA');
    assert.ok(snapshot.itemSourceIds.includes('pay-30'));
    assert.ok(snapshot.itemSourceIds.includes('cpn-1'));
    assert.ok(snapshot.itemSourceIds.includes('r1'));
    assert.ok(!snapshot.itemSourceIds.includes('pay-99'));
    assert.equal(selectSettlementItems(periodEntries()).every((row) => row.relatedOrderId !== null || row.sourceKind === 'restock'), true);
  });

  it('rejects already settled sources before a new settlement', () => {
    const settledCoupon = classifyCouponSubsidy({
      id: 'cpn-1',
      customerId: 'cust-wang',
      customerName: '王小姐',
      couponId: 'c1',
      couponCode: 'PT10-200',
      discountAmount: 200,
      relatedRefillOrderId: 'refill-12',
      relatedRefillDisplay: 'RFP-240428-0012',
      storeId: STORE,
      redeemedAt: at('2024-05-19T15:00:00'),
      settlementStatus: 'SETTLED',
    });
    assert.throws(
      () =>
        buildSettlementSnapshot({
          ...samplePeriod(),
          entries: [settledCoupon],
          paymentMethod: 'BANK_TRANSFER',
        }),
      DuplicateSettlementError,
    );
  });

  it('creates settlement and items before marking sources, inside one transaction', async () => {
    const snapshot = buildSettlementSnapshot({
      ...samplePeriod(),
      entries: periodEntries(),
      paymentMethod: 'BANK_TRANSFER',
    });
    const calls: string[] = [];
    const result = await runSettlementTransaction(async (fn) => {
      calls.push('tx:start');
      const out = await fn({
        findSettledSourceIds: async () => {
          calls.push('find');
          return [];
        },
        createSettlement: async () => {
          calls.push('createSettlement');
          return { id: 'st-1' };
        },
        createItems: async () => {
          calls.push('createItems');
        },
        markSourcesSettled: async () => {
          calls.push('markSettled');
        },
      });
      calls.push('tx:end');
      return out;
    }, snapshot);
    assert.equal(result.id, 'st-1');
    assert.deepEqual(calls, [
      'tx:start',
      'find',
      'createSettlement',
      'createItems',
      'markSettled',
      'tx:end',
    ]);
  });

  it('does not mark sources settled when a source was already in another settlement', async () => {
    const snapshot = buildSettlementSnapshot({
      ...samplePeriod(),
      entries: periodEntries(),
      paymentMethod: 'BANK_TRANSFER',
    });
    const calls: string[] = [];
    await assert.rejects(
      () =>
        runSettlementTransaction(async (fn) => {
          return fn({
            findSettledSourceIds: async (ids) => {
              calls.push('find');
              return [ids[0]!];
            },
            createSettlement: async () => {
              calls.push('createSettlement');
              return { id: 'st-x' };
            },
            createItems: async () => {
              calls.push('createItems');
            },
            markSourcesSettled: async () => {
              calls.push('markSettled');
            },
          });
        }, snapshot),
      DuplicateSettlementError,
    );
    assert.deepEqual(calls, ['find']);
  });

  // 原案為「StoreSettlement 表不存在所以不寫入」。該表不再是本流程的寫入目標，
  // 現在的寫入目標是 HQ Settlement ＋ SettlementSourceItem，並由伺服器端 flag 控制。
  // 因此本案改為驗證「寫入開關關閉時拒寫並回傳明確 code」，且過程不連任何資料庫。
  it('refuses to persist while the server-side write flag is off', async () => {
    delete process.env[SETTLEMENT_WRITE_FLAG_ENV];
    const period = samplePeriod();
    const draft = buildSettlementDraft({
      merchantId: period.storeId,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      intendedPaymentMethod: 'BANK_TRANSFER',
      operationSeq: 0,
      sources: [],
    });
    const result = await persistStoreSettlement({
      draft,
      submitted: {
        sourceKeysDigest: draft.sourceKeysDigest,
        amountsDigest: draft.amountsDigest,
      },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 'WRITE_DISABLED');
      assert.match(result.error, /尚未啟用/);
    }
  });

  it('returns the same totals when the same entries are summarized again', () => {
    const first = summarizeStoreLedger(periodEntries());
    const second = summarizeStoreLedger(periodEntries());
    assert.deepEqual(first, second);
  });
});
