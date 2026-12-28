import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendFinancialEventTx,
  financialLedgerDualWriteEnabled,
} from '@/lib/finance/append-financial-event';

const input = {
  orderId: 'order-1',
  refillOrderId: null,
  merchantId: null,
  sourceKind: 'line_shop',
  eventType: 'payment_confirmed',
  amountTwd: 520,
  idempotencyKey: 'line_shop:order-1:payment_confirmed',
  occurredAt: new Date('2026-12-04T12:00:00.000Z'),
  actorType: 'hq',
  actorId: 'user-1',
  metadata: { paymentMethod: 'manual_transfer' },
} as const;

test('dual write is enabled only by the explicit value 1', () => {
  assert.equal(financialLedgerDualWriteEnabled({}), false);
  assert.equal(financialLedgerDualWriteEnabled({ FINANCIAL_LEDGER_DUAL_WRITE: 'true' }), false);
  assert.equal(financialLedgerDualWriteEnabled({ FINANCIAL_LEDGER_DUAL_WRITE: '1' }), true);
});

test('disabled dual write never touches the ledger table', async () => {
  const tx = {
    financialEvent: {
      create: async () => { throw new Error('must not query'); },
      findUnique: async () => { throw new Error('must not query'); },
    },
  };

  assert.deepEqual(await appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], input, { enabled: false }), {
    outcome: 'disabled',
  });
});

test('creates an immutable payment event when enabled', async () => {
  let created: unknown;
  const tx = {
    financialEvent: {
      create: async (args: unknown) => {
        created = args;
        return { id: 'event-1' };
      },
      findUnique: async () => null,
    },
  };

  assert.deepEqual(await appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], input, { enabled: true }), {
    outcome: 'created',
    eventId: 'event-1',
  });
  assert.deepEqual(created, { data: input });
});

test('same idempotency key and payload is an idempotent retry', async () => {
  const tx = {
    financialEvent: {
      create: async () => { throw new Error('must not create'); },
      findUnique: async () => ({ id: 'event-existing', ...input }),
    },
  };

  assert.deepEqual(await appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], input, { enabled: true }), {
    outcome: 'already_recorded',
    eventId: 'event-existing',
  });
});

test('conflicting payload for an existing key fails closed', async () => {
  const tx = {
    financialEvent: {
      create: async () => { throw new Error('must not create'); },
      findUnique: async () => ({ id: 'event-existing', ...input, amountTwd: 1 }),
    },
  };

  await assert.rejects(
    appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], input, { enabled: true }),
    /冪等鍵已存在但內容不一致/,
  );
});

test('a concurrent unique-key race fails closed for a clean transaction retry', async () => {
  const tx = {
    financialEvent: {
      create: async () => { throw { code: 'P2002' }; },
      findUnique: async () => null,
    },
  };

  await assert.rejects(
    appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], input, { enabled: true }),
    /同時寫入衝突/,
  );
});

test('rejects fractional amounts and ambiguous sources before writing', async () => {
  const tx = {
    financialEvent: {
      create: async () => { throw new Error('must not write'); },
      findUnique: async () => null,
    },
  };

  await assert.rejects(
    appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], { ...input, amountTwd: 10.5 }, { enabled: true }),
    /整數/,
  );
  await assert.rejects(
    appendFinancialEventTx(tx as unknown as Parameters<typeof appendFinancialEventTx>[0], { ...input, refillOrderId: 'refill-1' }, { enabled: true }),
    /來源只能擇一/,
  );
});
